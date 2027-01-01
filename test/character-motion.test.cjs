const test = require('node:test');
const assert = require('node:assert/strict');
const { readSvg } = require('../desktop/svg.cjs');
const { createFla } = require('../desktop/fla.cjs');
const { unzipSync, strFromU8 } = require('fflate');
const { chromium } = require('playwright');
const { analyze, posesFor, settingsOf, animatedSvg, frameCount } = require('../desktop/character-motion.cjs');

const roles = [
  ['thigh-left', '左大腿', 'M78 130H96V180H78Z'], ['shin-left', '左小腿', 'M78 180H96V240H78Z'],
  ['shoe-left', '左鞋', 'M68 240H99V256H68Z'], ['thigh-right', '右大腿', 'M104 130H122V180H104Z'],
  ['shin-right', '右小腿', 'M104 180H122V240H104Z'], ['shoe-right', '右鞋', 'M101 240H132V256H101Z'],
  ['upper-arm-left', '左上臂', 'M48 75H68V110H48Z'], ['forearm-left', '左前臂', 'M43 105H63V140H43Z'],
  ['hand-left', '左手', 'M40 137H60V150H40Z'], ['upper-arm-right', '右上臂', 'M132 75H152V110H132Z'],
  ['forearm-right', '右前臂', 'M137 105H157V140H137Z'], ['hand-right', '右手', 'M140 137H160V150H140Z'],
  ['torso', '躯干', 'M68 65H132V145H68Z'], ['pelvis', '腰胯', 'M73 130H127V160H73Z'],
  ['head', '头部', 'M75 20H125V72H75Z'], ['hair', '头发', 'M70 15H130V55H70Z'],
];
const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="200" height="270" viewBox="0 0 200 270">' +
  roles.map(([id, label, d]) => '<g id="' + id + '" inkscape:label="' + label + '"><path d="' + d + '" fill="#e58a79" stroke="#332a2c" stroke-width="2"/></g>').join('') + '</svg>';

test('front walk preview uses existing limb layers and exports an editable variable-frame FLA', () => {
  const artwork = readSvg(svg);
  const mapping = analyze(artwork.root, artwork.layers);
  const poses = posesFor(artwork.root, mapping, settingsOf());
  assert.equal(poses.length, frameCount);
  assert.ok(Array.from(poses[4].getElementsByTagName('g')).find(node => node.getAttribute('id') === 'thigh-left')
    .getAttribute('transform'));
  assert.match(animatedSvg(poses, { mapping, settings: settingsOf() }), /@keyframes ink-walk-/);
  const data = createFla(poses, artwork.viewBox, artwork.layers,
    { name: '正面走路', fps: 12, poseAt: poses.map((_, index) => index) }, 'Walk');
  const archive = unzipSync(data);
  const document = strFromU8(archive['DOMDocument.xml']);
  assert.match(document, /frameRate="12"/);
  assert.match(strFromU8(archive['LIBRARY/Expression.xml']), /DOMFrame index="15"/);
  assert.equal(Object.keys(archive).some(name => /\.dat$/i.test(name)), false);
});

test('walk settings reject invalid values and missing limb pairs fail clearly', () => {
  assert.throws(() => settingsOf({ stride: 101 }), /动作参数/);
  const artwork = readSvg(svg.replace(/<g id="shoe-right"[\s\S]*?<\/g>/, ''));
  assert.throws(() => analyze(artwork.root, artwork.layers), /shoeRight/);
});

test('dynamic SVG animates its vector layers in Chromium', async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const artwork = readSvg(svg);
  const mapping = analyze(artwork.root, artwork.layers);
  const output = animatedSvg(posesFor(artwork.root, mapping, settingsOf()), { mapping, settings: settingsOf() });
  const page = await browser.newPage();
  await page.setContent(output);
  await page.waitForFunction(() => document.getAnimations().length > 0);
  const before = await page.locator('#thigh-left').evaluate(node => getComputedStyle(node).transform);
  await page.waitForTimeout(450);
  const after = await page.locator('#thigh-left').evaluate(node => getComputedStyle(node).transform);
  assert.notEqual(after, before);
});
