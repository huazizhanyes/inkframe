const test = require('node:test');
const assert = require('node:assert/strict');
const { strFromU8, unzipSync } = require('fflate');
const { DOMParser } = require('@xmldom/xmldom');
const { Projects } = require('../desktop/projects.cjs');

const exportXml = (body, layer) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80">${body}</svg>`;
  const data = Projects.prototype.exportArtwork({ name: '桌子与灯' }, svg, layer, 'fla', true);
  const files = unzipSync(data);
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith('.xml')) assert.doesNotMatch(strFromU8(bytes), /isDrawingObject/);
  }
  return new DOMParser().parseFromString(strFromU8(files['DOMDocument.xml']), 'application/xml');
};

test('FLA preserves isolated object groups and exposes native fills and strokes inside', () => {
  const doc = exportXml(`<g id="table"><rect width="80" height="30"/></g>
    <g id="items"><g aria-label="灯"><g fill="red"><circle cx="12" cy="15" r="7"/>
    <path d="M12 22V45" stroke="black" fill="none"/></g></g>
    <g aria-label="书"><rect x="40" width="10" height="12"/></g></g>`);
  const layers = Array.from(doc.getElementsByTagName('DOMLayer'));
  assert.deepEqual(layers.map(node => node.getAttribute('name')), ['items', 'table']);
  const groups = layers[0].getElementsByTagName('DOMGroup');
  assert.equal(groups.length, 3);
  assert.equal(groups[1].getElementsByTagName('DOMShape').length, 2);
  assert.equal(groups[1].getElementsByTagName('SolidStroke').length, 1);
  assert.equal(groups[2].getElementsByTagName('DOMShape').length, 1);
  assert.equal(layers[1].getElementsByTagName('DOMGroup').length, 1);
});

test('FLA selection includes referenced definitions but not other layers', () => {
  const doc = exportXml(`<g id="base"><rect id="tile" width="20" height="10"/></g>
    <g id="lid"><use href="#tile" x="20"/></g>`, 'lid');
  const layers = doc.getElementsByTagName('DOMLayer');
  assert.equal(layers.length, 1);
  assert.equal(layers[0].getAttribute('name'), 'lid');
  assert.equal(doc.getElementsByTagName('DOMShape').length, 1);
  assert.throws(() => exportXml('<g id="lid"><use href="#missing"/></g>'), { reference: 'missing' });
});

test('FLA window holes use the opposite side even for equally wound contours', () => {
  const doc = exportXml('<g id="window"><path fill-rule="evenodd" d="M0 0H90V70H0Z M5 5H25V55H5Z M35 5H85V55H35Z"/></g>');
  const edges = Array.from(doc.getElementsByTagName('Edge'));
  assert.deepEqual(edges.map(edge => edge.getAttribute('fillStyle0')), [null, '1', '1']);
  assert.equal(edges[0].getAttribute('fillStyle1'), '1');
});
