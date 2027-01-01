const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeCanvas, readPsd } = require('ag-psd');
const { createPsdBuffer, createRasterBuffer } = require('../desktop/psd.cjs');
const { renderInProcess } = require('../desktop/drawing-render-process.cjs');

initializeCanvas(undefined, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
const decode = buffer => readPsd(buffer, { useImageData: true });
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40px" height="24" viewBox="0 0 20 12">'
  + '<defs><clipPath id="cut"><rect x="5" y="3" width="4" height="6"/></clipPath></defs>'
  + '<g id="skin-base" aria-label="肤色底"><rect width="20" height="12" fill="blue"/></g>'
  + '<g id="detail" aria-label="左眼"><rect id="red" x="2" width="10" height="10" fill="red" opacity=".5" clip-path="url(#cut)"/></g>'
  + '<g id="invisible" display="none"><rect width="5" height="5"/></g></svg>';

test('PSD retains paint order, labels, empty layers, clipping, offsets and straight alpha', () => {
  const doc = decode(createPsdBuffer(svg));
  assert.deepEqual([doc.width, doc.height, doc.bitsPerChannel], [40, 24, 8]);
  assert.deepEqual(doc.children.map(layer => layer.name), ['肤色底', '左眼', 'invisible']);
  assert.ok(doc.children.every(layer => !layer.mask && !layer.vectorMask && !layer.children));
  const [, eye, empty] = doc.children;
  assert.deepEqual([eye.left, eye.top, eye.right, eye.bottom], [10, 6, 18, 18]);
  assert.deepEqual([...eye.imageData.data.slice(0, 3)], [255, 0, 0]);
  assert.ok(Math.abs(eye.imageData.data[3] - 128) <= 1);
  assert.equal(empty.imageData, undefined);
  const index = (10 + 6 * doc.width) * 4;
  const [red, green, blue, alpha] = doc.imageData.data.slice(index, index + 4);
  assert.ok(red >= 127 && red <= 128 && green === 0 && Math.abs(blue - 127.5) <= .5 && alpha === 255);
});

test('2× export sizes use intrinsic pixels, retain canvas alignment and omit skin only when requested', () => {
  const doc = decode(createPsdBuffer(svg, undefined, { scale: 2, excludeSkinBase: true }));
  assert.deepEqual([doc.width, doc.height], [80, 48]);
  assert.equal(doc.imageData.data[3], 0);
  assert.deepEqual(doc.children.map(layer => layer.name), ['左眼', 'invisible']);
  assert.deepEqual([doc.children[0].left, doc.children[0].top], [20, 12]);
  const doc2 = decode(createPsdBuffer(svg, 'detail'));
  assert.deepEqual(doc2.children.map(layer => layer.name), ['左眼']);
  assert.deepEqual([doc2.width, doc2.height, doc2.imageData.data[3]], [40, 24, 0]);
  const png = createRasterBuffer(svg, { layerId: 'detail', scale: 2 });
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [80, 48]);
  assert.deepEqual(png, createRasterBuffer(svg, { scale: 2, excludeSkinBase: true }));
});

test('cross-layer references resolve even in isolated export and >24-layer scenes', () => {
  const copies = Array.from({ length: 28 }, (_, n) => '<g id="copy' + n + '"><use href="#red" x="1"/></g>').join('');
  const many = svg.replace('</svg>', copies + '</svg>');
  const doc = decode(createPsdBuffer(many, undefined, { excludeSkinBase: true }));
  assert.equal(doc.children.length, 30);
  assert.equal(doc.children.at(-1).left, 12);
  assert.equal(decode(createPsdBuffer(many, 'copy0')).children[0].left, 12);
});

test('invalid selection, missing definitions, oversized canvases and unsupported scales fail before output', () => {
  assert.throws(() => createPsdBuffer(svg, 'absent'), /不在当前版本/);
  assert.throws(() => createPsdBuffer(svg, 'skin-base', { excludeSkinBase: true }), /肤色底/);
  assert.throws(() => createPsdBuffer(svg, 'invisible'), /可导出/);
  assert.throws(() => createRasterBuffer(svg, { scale: 3 }), /倍率/);
  assert.throws(() => createRasterBuffer(svg.replace('40px', '30001')), /尺寸过大/);
  assert.throws(() => createPsdBuffer(svg.replace('40px', '6000').replace('height="24"', 'height="6000"')), /尺寸过大/);
  assert.throws(() => createPsdBuffer(svg.replace('#cut', '#missing')), /missing/);
});

test('the renderer returns actual PSD and PNG buffers from a separate process', async () => {
  const [psd] = await renderInProcess({ psd: { svg, layer: 'detail' } });
  assert.ok(Buffer.isBuffer(psd.psd));
  assert.equal(decode(psd.psd).children[0].name, '左眼');
  const [png] = await renderInProcess({ raster: { svg, scale: 2 } });
  assert.deepEqual(png.png, createRasterBuffer(svg, { scale: 2 }));
});
