const { constants, watch } = require('node:fs');
const { XMLSerializer } = require('@xmldom/xmldom');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readSvg, previewSvg, validateExportReferences } = require('./svg.cjs');
const { isDrawable } = require('./drawing-render.cjs');

const previewLimit = 8 * 1024 * 1024;
// Local Codex writes complete draft snapshots. A short throttle keeps the
// canvas visibly progressing while avoiding a render for every filesystem
// event on Windows.
const previewInterval = 1000;
const previewFiles = ['result.svg', 'progress.svg'];
const groups = root => Array.from(root.childNodes).filter(node => node.localName === 'g');
const rootPaintDefaults = new Map([
  ['fill', 'black'], ['stroke', 'none'], ['stroke-width', '1'], ['stroke-linecap', 'butt'], ['stroke-linejoin', 'miter'],
]);

// Display the completed prefix of a refinement in front of the remaining
// draft layers. If coordinates or drawing order change, keep the last draft
// until a complete tool submission replaces it.
function refinementFrame(draft, incoming) {
  if (!draft) return incoming;
  const prior = readSvg(draft);
  const next = readSvg(incoming);
  if (prior.viewBox.some((v, i) => v !== next.viewBox[i]) || prior.layers[0]?.id !== next.layers[0]?.id) return null;
  const rootAttributes = new Map([...Array.from(prior.root.attributes), ...Array.from(next.root.attributes)]
    .map(({ name }) => [name, true]));
  for (const name of rootAttributes.keys()) {
    if (/^(?:xmlns(?::.*)?|width|height|viewBox|version|id|aria-label)$/.test(name) || rootPaintDefaults.has(name)) continue;
    if (prior.root.getAttribute(name) !== next.root.getAttribute(name)) return null;
  }
  const order = new Map(prior.layers.map(({ id }, i) => [id, i]));
  const root = next.root;
  const previous = groups(prior.root);
  const current = groups(root);
  const currentById = new Map(current.map(group => [group.getAttribute('id'), group]));
  // A refined gradient may reuse an old ID with different stops. Give the old
  // definition its own ID before copying references needed by the draft tail.
  const occupied = new Set(Array.from(root.getElementsByTagName('*'), node => node.getAttribute('id')));
  const renamed = new Map();
  for (const defs of Array.from(prior.root.childNodes).filter(node => node.localName === 'defs')) {
    for (const node of Array.from(defs.getElementsByTagName('*'))) {
      const id = node.getAttribute('id');
      if (!id || !occupied.has(id)) continue;
      let name = 'draft-' + id;
      while (occupied.has(name) || prior.root.ownerDocument.getElementById(name)) name = 'd-' + name;
      occupied.add(name);
      renamed.set(id, name);
      node.setAttribute('id', name);
    }
  }
  if (renamed.size) {
    for (const node of [prior.root, ...Array.from(prior.root.getElementsByTagName('*'))]) {
      for (const attr of Array.from(node.attributes)) {
        const href = attr.localName === 'href';
        const id = href ? attr.value.trim().slice(1) : /^url\(\s*['"]?#([\w:.-]+)['"]?\s*\)$/i.exec(attr.value.trim())?.[1];
        if (renamed.has(id)) node.setAttributeNS(attr.namespaceURI, attr.name, href ? '#' + renamed.get(id) : 'url(#' + renamed.get(id) + ')');
      }
    }
  }

  // A new root color must not recolor layers that have not arrived yet.
  // Resolve draft paint after renaming its gradients, only on the merged copy.
  const inherited = [...rootPaintDefaults].filter(([name]) => prior.root.getAttribute(name) !== root.getAttribute(name));
  const merged = previous.map(group => {
    const replacement = currentById.get(group.getAttribute('id'));
    const copy = root.ownerDocument.importNode(replacement ?? group, true);
    if (!replacement) {
      for (const [name, initial] of inherited) {
        if (!copy.hasAttribute(name) || /^(inherit|unset)$/i.test(copy.getAttribute(name))) {
          copy.setAttribute(name, prior.root.getAttribute(name) || initial);
        }
      }
    }
    return copy;
  });
  const positionOf = id => merged.findIndex(group => group.getAttribute('id') === id);
  for (let i = 0, lastIncomingId; i < current.length; i++) {
    const group = current[i];
    const id = group.getAttribute('id');
    if (order.has(id)) {
      lastIncomingId = id;
      continue;
    }
    let position = lastIncomingId ? positionOf(lastIncomingId) + 1 : -1;
    if (position < 0) {
      const following = current.slice(i + 1).find(item => order.has(item.getAttribute('id')));
      position = following ? positionOf(following.getAttribute('id')) : merged.length;
    }
    merged.splice(position, 0, root.ownerDocument.importNode(group, true));
    lastIncomingId = id;
  }

  for (const group of groups(root)) root.removeChild(group);
  for (const group of merged) root.appendChild(group);
  validateExportReferences(root, prior.root);
  return new XMLSerializer().serializeToString(root);
}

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
  const close = () => {
    stopped = true;
    controller.abort();
    clearTimeout(timer);
    clearInterval(poll);
    watcher?.close();
    return Promise.allSettled([...pendingReads, activeSample]);
  };
  // A tool submission must reach the canvas before its receipt is returned.
  // Drain an older filesystem sample first so it cannot overwrite this one.
  close.flush = async () => {
    while (reading && !stopped) await activeSample;
    if (stopped) return;
    clearTimeout(timer);
    timer = null;
    activeSample = sample();
    await activeSample;
  };
  return close;
}

module.exports = { drawingFrame, observeDrawingPreview, refinementFrame };
