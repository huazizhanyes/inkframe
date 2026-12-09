const { constants, watch } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readSvg, previewSvg } = require('./svg.cjs');
const { isDrawable } = require('./drawing-render.cjs');

const previewLimit = 8 * 1024 * 1024;
const previewInterval = 5000;
const previewFiles = ['result.svg', 'progress.svg'];

async function drawingFrame(svg, signal = AbortSignal.timeout(5000)) {
  if (!svg || Buffer.byteLength(svg) > previewLimit) return null;
  try {
    const info = readSvg(svg);
    return await isDrawable(info, 512, signal) ? previewSvg(info) ?? svg : null;
  }
  catch { return null; }
}

function observeDrawingPreview(cwd, publish, interval = previewInterval, archive) {
  let watcher;
  let timer;
  let stopped = false;
  let pending = false;
  let reading = false;
  let previous;
  let publishedAt = 0;
  let lastSample;
  let activeSample;
  const controller = new AbortController();

  const numbered = name => /^draft-\d{4}\.svg$/.test(name);
  async function readDraft(names) {
    for (const name of names) {
      const file = path.join(cwd, name);
      const stat = await fs.lstat(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!stat?.isFile() || !stat.size || stat.size > previewLimit) continue;
      const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || !opened.size || opened.size > previewLimit) continue;
        const buffer = Buffer.alloc(opened.size + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead === opened.size) return buffer.toString('utf8', 0, bytesRead);
      } finally { await handle.close(); }
    }
  }

  async function sample() {
    timer = null;
    pending = false;
    reading = true;
    try {
      const names = (await fs.readdir(cwd)).filter(numbered).sort().reverse();
      const svg = await readDraft(['result.svg', ...names, 'progress.svg']);
      if (stopped || !svg || svg === lastSample) return;
      lastSample = svg;
      const frame = await drawingFrame(svg, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
      if (!stopped && frame && frame !== previous) {
        await publish(frame, svg);
        previous = frame;
        publishedAt = Date.now();
      }
    } catch { /* The next file change can provide a complete snapshot. */ }
    finally {
      reading = false;
      if (pending) schedule();
    }
  }

  function schedule() {
    if (stopped) return;
    pending = true;
    if (!timer && !reading) timer = setTimeout(() => { activeSample = sample(); }, Math.max(100, publishedAt + interval - Date.now()));
  }

  const pendingReads = new Set();
  function capture(name) {
    // Read on notification so the preview throttle cannot discard an intermediate draft.
    const read = readDraft([name]).then(async svg => {
      if (!svg) return;
      try { readSvg(svg); } catch { return; }
      await archive(svg);
    }).catch(() => {}).finally(() => pendingReads.delete(read));
    pendingReads.add(read);
  }
  try {
    watcher = watch(cwd, { persistent: false }, (_event, name) => {
      if (!name || previewFiles.includes(name) || numbered(name)) {
        if (name && archive) capture(name);
        schedule();
      }
    });
    watcher.on('error', () => watcher.close());
  } catch { /* An unavailable file watcher cannot block drawing. */ }
  const poll = setInterval(schedule, previewInterval);
  poll.unref();
  schedule();
  return () => {
    stopped = true;
    controller.abort();
    clearTimeout(timer);
    clearInterval(poll);
    watcher?.close();
    return Promise.allSettled([...pendingReads, activeSample]);
  };
}

module.exports = { drawingFrame, observeDrawingPreview };
