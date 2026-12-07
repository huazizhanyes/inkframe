const { join } = require('node:path');
const { fork } = require('node:child_process');

const entry = join(__dirname, 'drawing-render-worker.cjs');

function renderInProcess(request, signal = AbortSignal.timeout(10000)) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const electron = process.type === 'browser' && require('electron');
    const child = electron
      ? electron.utilityProcess.fork(entry, [], { serviceName: 'Inkframe SVG Renderer', stdio: 'pipe' })
      : fork(entry, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });

    // Drain logs even if the native renderer aborts before sending a response.
    child.stdout?.resume();
    child.stderr?.resume();
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      child.kill();
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => finish(new Error('本地 SVG 渲染已中止或超时。', { cause: signal.reason }));
    child.once('error', error => finish(new Error('无法运行本地 SVG 渲染进程。', { cause: error })));
    child.once('exit', code => finish(new Error('本地 SVG 渲染进程异常退出（' + code + '）。')));
    child.once('message', response => {
      if (!Array.isArray(response.images)) finish(new Error(response.error || '本地 SVG 渲染未返回图像。'));
      else finish(null, response.images.map(image => ({ ...image, png: image.png && Buffer.from(image.png) })));
    });
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (signal.aborted) abort();
      else if (electron) child.postMessage(request);
      else child.send(request, error => { if (error) finish(error); });
    } catch (error) { finish(error); }
  });
}

module.exports = { renderInProcess };
