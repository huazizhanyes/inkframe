const test = require('node:test');
const assert = require('node:assert/strict');
const { readSvg, animateSvg, svgExport } = require('../desktop/svg.cjs');
const { createStaticFla } = require('../desktop/fla.cjs');
const { parsePlan } = require('../desktop/drawing-plan.cjs');
const { checklist, extraViews, reviewChecks } = require('../desktop/drawing-checks.cjs');
const { digest } = require('../desktop/drawing-review.cjs');
const { Resvg } = require('@resvg/resvg-js');
const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900">${body}</svg>`;
const box = '<rect width="90" height="50"/>';
const group = (id, body = box) => `<g id="${id}">${body}</g>`;
const plan = target => parsePlan(JSON.stringify({ target, ambiguous:false, scope:'other', angle:'other', pose:'', reason:'', occlusion:'', movableProp:true, lowerBodyGarment:'unknown' }));

test('prop hints stay scoped, fixed props are exempt', () => {
  assert.equal(plan('scene').movableProp,undefined);
  assert.equal(plan('prop').movableProp,true);
  assert.equal(checklist({type:'prop',drawingQuality:'standard'}, {image:{}}, svg(group('cup'))),null);
  assert.equal(checklist({type:'prop',drawingQuality:'fast'}, {image:{},plan:plan('prop')}),null);
});
test('opening checks require a visible body, moving part and no loose highlights or knobs', async () => {
  const options = {type:'prop',drawingQuality:'standard'};
  const stage = {image:{},plan:plan('prop')};
  const good = group('prop-body')+group('prop-moving-lid',group('knob'));
  for (const [body,missing] of [[good,[]],[good+group('lid-knob'),['装饰归组']],[good+group('highlights'),['装饰归组']],
    [group('prop-body'),['活动件独显']],[group('prop-body','<path d="M1 2"/>')+group('lid'),['主体独显']]]) {
    const source = svg(body);
    const list = checklist(options,stage,source);
    const evidence = {svgHash:digest(source),referenceHash:'ref',done:[]};
    const result = await extraViews(source,list,evidence);
    const verdict = reviewChecks(list,{...evidence,diagnostics:{evidence}}, {status:'pass'});
    assert.deepEqual(verdict.checks.missing,missing);
    assert.equal(verdict.status,missing.length?'needs_work':'pass');
    if (!missing.length) assert.deepEqual(result.frames.map(f=>f.label),['主体独显','活动件独显']);
  }
});
test('Animate conversion shortens generated controls, preserves endpoints and inline clip definitions in FLA', () => {
  const source = svg(group('room','<clipPath id="c">'+box+'</clipPath><path clip-path="url(#c)" d="M1 1 Q2 5 3.123456 7Z"/>'));
  const info = readSvg(source);
  const exported = animateSvg(info,null,true);
  assert.match(exported,/C 1\.667 3\.667 .* 3\.123456 7 Z/);
  assert.ok(createStaticFla(info,'room','room').length > 100);
  const fine = animateSvg(readSvg(svg(group('tree','<path transform="scale(10000)" d="M0 0 Q1 1 4 5"/>'))),null,true);
  assert.match(fine,/C 0\.6666667/);
});

test('Animate mirrors a shared linear fill separately at each joint without changing the original', () => {
  const info = readSvg(svg('<defs><linearGradient id="jeans" gradientUnits="userSpaceOnUse" x1="10" y1="44" x2="60" y2="48">'
    + '<stop id="dark" stop-color="#334455"/><stop offset="1" stop-color="#112233" stop-opacity=".6"/></linearGradient></defs>'
    + '<g id="upper" fill="url(#jeans)"><rect width="80" height="60"/></g>'
    + group('lower','<rect y="50" width="80" height="60" fill="url(#jeans)"/>')));
  const original = svgExport(info, null, true);
  for (const layer of [null, 'lower']) {
    const output = animateSvg(info, layer, true);
    const result = readSvg(output);
    const fills = Array.from(result.root.getElementsByTagName('path'), p => {
      const g = p.ownerDocument.getElementById(p.getAttribute('fill').slice(5, -1));
      assert.equal(g.getAttribute('gradientUnits'), 'userSpaceOnUse');
      assert.equal(g.getElementsByTagName('stop')[1].getAttribute('stop-opacity'), '.6');
      return ['x1','y1','x2','y2'].map(key => Number(g.getAttribute(key)));
    });
    assert.deepEqual(fills, layer ? [[10,116,60,112]] : [[10,16,60,12],[10,116,60,112]]);
    assert.equal(animateSvg(result, layer, true), output);
  }
  assert.equal(svgExport(info, null, true), original);
  assert.doesNotMatch(original, /inkframe-animate-fill/);
});

test('Animate projects diagonal gradients on non-square shapes and leaves other paint intact', () => {
  const info = readSvg(svg('<defs><linearGradient id="skin" x2="100%" y2="100%"><stop stop-color="#aaa"/></linearGradient>'
    + '<radialGradient id="shine"/><linearGradient id="flat"/></defs>'
    + group('head','<rect x="10" y="20" width="100" height="50" fill="url(#skin)" transform="translate(5 2)"/>'
      + '<circle r="6" fill="url(#shine)"/><rect width="9" height="6" fill="url(#flat)"/>')));
  const result = readSvg(animateSvg(info, null, false));
  const [face, shine, flat] = result.root.getElementsByTagName('path');
  const g = face.ownerDocument.getElementById(face.getAttribute('fill').slice(5, -1));
  assert.deepEqual(['x1','y1','x2','y2'].map(key => Number(g.getAttribute(key))), [10,70,50,-10]);
  assert.equal(face.getAttribute('transform'), 'translate(5 2)');
  assert.equal(shine.getAttribute('fill'), 'url(#shine)');
  assert.equal(flat.getAttribute('fill'), 'url(#flat)');
});

test('Animate exports direct clip silhouettes with local references, offsets and clip rules', () => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 96 64">'
    + '<defs><path id="river" transform="translate(3 2)" d="M0 0H20V20H0Z M5 5H15V15H5Z"/>'
    + '<rect id="arch" width="8" height="12" x="64"/>'
    + '<clipPath id="cut"><use id="mask-edge" xlink:href="#river" x="4px" y="3" transform="scale(2)" clip-rule="evenodd"/>'
    + '<use href="#arch" x="5"/></clipPath></defs>'
    + group('water','<rect width="96" height="64" fill="blue" clip-path="url(#cut)"/>')
    + group('land','<circle cx="87" cy="52" r="5"/>') + '</svg>';
  const info = readSvg(source);
  const raster = text => new Resvg(text).render().pixels;
  for (const layer of [null, 'water']) {
    const output = animateSvg(info, layer, true);
    const root = readSvg(output).root;
    assert.equal(root.getElementsByTagName('use').length, 0);
    const edge = root.ownerDocument.getElementById('mask-edge');
    assert.equal(edge.parentNode.localName, 'clipPath');
    assert.equal(edge.getAttribute('clip-rule'), 'evenodd');
    assert.equal(edge.getAttribute('transform'), 'scale(2) translate(4 3) translate(3 2)');
    const actual = raster(output);
    assert.equal(actual[(12*96+16)*4+3], 255);
    assert.equal(actual[(30*96+34)*4+3], 0);
    assert.equal(actual[(5*96+71)*4+3], 255);
    assert.equal(actual[(52*96+87)*4+3], layer ? 0 : 255);
  }
  assert.equal(info.root.getElementsByTagName('use').length, 2);
});

test('Animate clip references still reject missing or non-shape targets and recursive instances', () => {
  const make = id => readSvg(svg('<defs><clipPath id="cut"><use href="#'+id+'"/></clipPath></defs>'+group('tree')));
  assert.throws(() => animateSvg(make('missing')), /缺少 SVG 引用/);
  assert.throws(() => animateSvg(make('tree')), /只能直接引用/);
  assert.throws(() => animateSvg(readSvg(svg(group('loop','<use href="#loop"/>')))), /循环图形引用/);
});
