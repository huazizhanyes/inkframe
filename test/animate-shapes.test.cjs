const test = require('node:test');
const assert = require('node:assert/strict');
const { unzipSync, strFromU8 } = require('fflate');
const { Resvg } = require('@resvg/resvg-js');
const { Projects } = require('../desktop/projects.cjs');

function render(body, format = 'shape-fla') {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80" width="100" height="80">' + body + '</svg>';
  const data = Projects.prototype.exportArtwork({ name: 'scene' }, svg, null, format, true);
  if (!format.endsWith('fla')) return data;
  const files = unzipSync(data);
  assert.equal(Object.keys(files).filter(k => k.endsWith('.xml')).length, 1);
  const xml = strFromU8(files['DOMDocument.xml']);
  assert.doesNotMatch(xml, /isDrawingObject|layerType="(?!folder")|DOMSymbolInstance|DOMBitmap/);
  if (format === 'shape-fla') assert.doesNotMatch(xml, /DOMGroup/);
  return xml;
}

test('window bars keep distinct centerlines and stop at the visible boundary', () => {
  const body = '<defs><clipPath id="pane"><rect width="50" height="40"/></clipPath></defs>'
    + '<g id="window" transform="translate(5 4)" clip-path="url(#pane)"><g aria-label="bars">'
    + '<path fill="none" stroke="black" d="M10 -5V60M20 -5V60M30 -5V60"/></g></g>';
  const xml = render(body);
  for (const x of [300, 500, 700]) assert.ok(xml.includes('!' + x + ' 80|' + x + ' 880'));
  assert.doesNotMatch(xml, /<fills>/);
  assert.match(render(body, 'fla'), /DOMGroup/);
  assert.doesNotMatch(render(body, 'animate-svg'), /clipPath|clip-path|<mask/);
  assert.match(render(body, 'svg'), /clip-path/);
});

test('binary masks preserve the actual hole in the painted area', () => {
  const body = '<defs><mask id="hole"><rect width="100" height="80" fill="white"/>'
    + '<circle cx="50" cy="40" r="15" fill="black"/></mask></defs>'
    + '<g id="panel"><rect width="100" height="80" mask="url(#hole)"/></g>';
  const svg = render(body, 'animate-svg');
  assert.doesNotMatch(svg, /mask=|<mask/);
  const pixels = new Resvg(svg).render().pixels;
  assert.equal(pixels[4 * 4050 + 3], 0);
  assert.equal(pixels[4 * 4005 + 3], 255);
  // Opposite windings need the same fill side. Compute signed areas using
  // the endpoints of the straight edges and quadratic arcs in this fixture.
  const areas = [...render(body).matchAll(/<Edge fillStyle([01])="1" edges="([^"]+)"/g)].map(([, side, data]) => {
    const points = data.split('!').slice(1).map(part => part.split(/[^0-9]+/).map(Number));
    return (side === '1' ? 1 : -1) * points.reduce((sum, p) => sum + p[0]*p.at(-1) - p[1]*p.at(-2), 0);
  });
  assert.equal(areas.length, 2);
  assert.ok(areas[0] * areas[1] < 0);
  assert.throws(() => render(body.replace('white', 'gray')), /软遮罩/);
});

test('split dashed outlines leave the fill intact and retain stroke scaling', () => {
  const xml = render('<g id="trim" stroke-dasharray="9 4"><path d="M0 1H30V20Z" fill="red" stroke="black" vector-effect="non-scaling-stroke"/></g>');
  assert.match(xml, /<fills>/);
  assert.match(xml, /scaleMode="none"/);
  assert.ok(xml.includes('!0 20|180 20!260 20|440 20'));
});

test('FLA recovers a broken curve before a new contour without changing standard SVG validation', () => {
  const body = '<g id="shadow"><path d="M0 0H20V10Q12 9 2ZM30 30H50V50Z"/></g>';
  assert.match(render(body), /!600 600/);
  assert.throws(() => render(body, 'svg'), /无效路径/);
});

test('native layers share one style table and keep overlapping paints isolated in layer folders', () => {
  const xml = render('<g id="items"><rect width="15" height="12" fill="red" stroke="navy"/>'
    + '<rect x="60" width="15" height="12" fill="blue" stroke="red"/>'
    + '<rect x="64" y="5" width="10" height="15" fill="green"/></g>');
  assert.equal(xml.match(/<DOMShape>/g).length, 2);
  assert.match(xml, /<DOMLayer name="items" [^>]*open="false" layerType="folder"/);
  assert.equal(xml.match(/parentLayerIndex="0"/g).length, 2);
  assert.match(xml, /<FillStyle index="2"><SolidColor color="#0000ff"/);
  assert.match(xml, /<Edge fillStyle1="2" strokeStyle="2" edges="!1200 0/);
  assert.match(xml, /<StrokeStyle index="2"><SolidStroke[^>]+><fill><SolidColor color="#ff0000"/);
});

test('the native edges, gradients and stroke widths follow the same transformed instance', () => {
  const xml = render('<defs><linearGradient id="wash"><stop stop-color="white"/><stop offset="1" stop-color="blue"/></linearGradient>'
    + '<path id="tile" d="M0 0H10V5H0Z" stroke="black" stroke-width="2" fill="url(#wash)"/></defs>'
    + '<g id="desk" transform="translate(45 5) scale(-2 2)"><use href="#tile" x="5" y="2"/>'
    + '<path d="M0 15H20" fill="none" stroke="red" stroke-width="3" vector-effect="non-scaling-stroke"/></g>');
  assert.doesNotMatch(xml, /<DOMShape><matrix>/);
  assert.match(xml, /<LinearGradient[^>]*><matrix><Matrix a="-[^"]+" [^>]*tx="25" ty="9"/);
  assert.match(xml, /fillStyle0="1" strokeStyle="1" edges="!700 180\|300 180/);
  assert.match(xml, /<SolidStroke weight="4"/);
  assert.match(xml, /<SolidStroke scaleMode="none" weight="3"/);
});

test('overlapping subpaths are not holes just because one vertex is inside another contour', () => {
  const xml = render('<g id="roofs"><path d="M0 0H50V40H0ZM42 28H72V48H42Z"/></g>');
  assert.equal(xml.match(/<Edge fillStyle1="1"/g).length, 2);
});

test('a gradient mask becomes a native opacity gradient or clipped color bands', () => {
  const draw = fill => '<defs><linearGradient id="fade"><stop stop-color="white" stop-opacity="0"/>'
    + '<stop offset="100%" stop-color="white"/></linearGradient>'
    + '<linearGradient id="paint" x2="0" y2="1"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>'
    + '<mask id="shadow"><rect width="100" height="80" fill="url(#fade)"/></mask></defs>'
    + '<g id="object" mask="url(#shadow)"><rect width="100" height="80" fill="' + fill + '"/></g>';
  for (const fill of ['#395984', 'url(#paint)']) {
    const svg = render(draw(fill), 'animate-svg');
    assert.doesNotMatch(svg, /<mask|mask=|clipPath/);
    const pixels = new Resvg(svg).render().pixels;
    for (const x of [3, 43, 93]) assert.ok(Math.abs(pixels[(4000 + x) * 4 + 3] - x * 2.55) < 8);
    const xml = render(draw(fill));
    assert.match(xml, /<LinearGradient/);
    if (fill === '#395984') assert.match(xml, /<GradientEntry color="#395984" alpha="0"/);
  }
});

test('a cropped repeating texture is real geometry and does not spill outside the panel', () => {
  const body = '<defs><pattern id="tiles" width="12" height="12" patternUnits="userSpaceOnUse">'
    + '<path d="M0 0H6V12H0Z" fill="#333"/></pattern></defs>'
    + '<g id="panel"><rect x="1" y="5" width="36" height="28" fill="url(#tiles)"/></g>';
  const svg = render(body, 'animate-svg');
  assert.doesNotMatch(svg, /pattern|clipPath|mask=/);
  const pixels = new Resvg(svg).render().pixels;
  const alpha = (x, y) => pixels[(y * 100 + x) * 4 + 3];
  assert.deepEqual([alpha(3, 4), alpha(3, 8), alpha(9, 8), alpha(15, 8), alpha(38, 8)], [0, 255, 0, 255, 0]);
  assert.match(render(body), /<SolidColor color="#333333"/);
});
