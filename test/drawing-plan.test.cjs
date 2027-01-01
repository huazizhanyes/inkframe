const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Projects } = require('../desktop/projects.cjs');
const { parsePlan, analyzeReference, classifyReference, planKey, resolveDraft, angles } = require('../desktop/drawing-plan.cjs');
const { renderViews, replaceGroups, renderArguments } = require('../desktop/drawing-render.cjs');
const { digest } = require('../desktop/drawing-review.cjs');
const { readSvg, checkLayerEdit } = require('../desktop/svg.cjs');
const { checklist, recordFrames, reviewChecks, extraViews } = require('../desktop/drawing-checks.cjs');
const resources = path.join(__dirname, '..', 'resources');
const plan = { target: 'character', scope: 'half', angle: 'profile', leftArm: 'hand', rightArm: 'hand',
  lowerBodyGarment: 'dress', ambiguous: false, reason: '单人', pose: '坐姿', occlusion: '左手在背后', headBox: [0.2,0,0.5,0.3] };
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
  + '<g id="head"><circle cx="45" cy="15" r="14"/></g>'
  + ['left','right'].map(side => ['upper-arm', 'forearm', 'hand'].map((part,i) =>
    `<g id="${part}-${side}"><rect x="${side === 'left' ? 45 : 70}" y="${30+i*20}" width="10" height="22"/></g>`).join('')).join('')
  + '<g id="torso"><rect x="20" y="28" width="50" height="72" fill="red"/></g></svg>';
const list = checklist({type:'character', drawingQuality:'animation'}, {image:{}, plan});
const pair = async (png, region) => ({ png, region });

test('scope prevents head or hand becoming a full figure; malformed results and stale decisions are rejected', () => {
  for (const scope of ['head','part']) assert.equal(parsePlan(JSON.stringify({...plan, scope})).target, 'head');
  assert.deepEqual(parsePlan(JSON.stringify({...plan, headBox:[0,0,2,2]})).headBox, []);
  assert.throws(() => parsePlan('{}'));
  const key = planKey('file','q','m','provider');
  const draft = { file:'file', target:'character', key };
  const p = { versions:[], reference:{file:'file'} };
  const cached = { key, plan };
  assert.equal(resolveDraft(p, draft, key, cached).type, 'character');
  assert.equal(resolveDraft(p, draft, key, cached).drawingQuality, 'animation');
  assert.throws(() => resolveDraft(p, {...draft, target:'prop'}, key, cached));
  assert.throws(() => resolveDraft(p, draft, planKey('file','q','other','provider'), cached));
  assert.throws(() => resolveDraft({...p,versions:[{}]}, draft, key, cached));
  assert.throws(() => resolveDraft(p, {...draft,file:'old'}, key, cached));
});
test('manual types ignore cached analysis and automatic review protects articulated parts', () => {
  const p = { versions:[], reference:{file:'file'}, drawingPlan:plan };
  for (const [target, quality] of Object.entries({character:'animation', head:'standard', scene:'standard', prop:'standard', faithful:'standard', expression:'fast'})) {
    const result = resolveDraft(p, { file:'file', target }, 'old', {key:'old', plan});
    assert.equal(result.drawingQuality, quality);
    assert.equal(result.drawingPlan, null);
  }
  const parse = extra => parsePlan(JSON.stringify({...plan, quality:'fast', ...extra}));
  assert.throws(() => parse({ imageVisible:false }));
  assert.equal(parse({target:'prop', movableProp:true}).quality,'standard');
  assert.equal(parse({target:'prop', movableProp:false}).quality,'fast');
  const object = parse({scope:'full',objectWithFaceOnly:true});
  assert.equal(object.target,'prop');
  assert.equal(object.leftArm,'none');
  assert.equal(object.lowerBodyGarment,'unknown');
  assert.equal(object.quality,'fast');
  assert.equal(parse({leftArm:'none',rightArm:'none'}).quality,'standard');
  assert.equal(parse({}).quality,'animation');
});
test('classification listens to only the ephemeral turn and cancels cleanly', async () => {
  const server = new EventEmitter();
  let interrupted = false;
  server.request = async (method, opts) => {
    if (method === 'thread/start') { assert.equal(opts.ephemeral,true); return {thread:{id:'t'}}; }
    if (method === 'turn/interrupt') { interrupted = true; return; }
    server.emit('notification','turn/completed',{threadId:'unrelated',turn:{status:'failed'}});
    return {turn:{id:'id'}};
  };
  const control = new AbortController();
  const pending = analyzeReference(server, '.', { file:'ref', prompt:'', model:'m', signal:control.signal });
  await new Promise(resolve => setImmediate(resolve));
  control.abort();
  await assert.rejects(pending, {name:'AbortError'});
  assert.equal(interrupted,true);
  assert.equal(server.listenerCount('notification')+server.listenerCount('disconnect'),0);
});
test('only the matching construction sheet is staged, and only for the character first draft', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkframe-plan-'));
  t.after(() => fs.rm(dir, {recursive:true,force:true}));
  const store = new Projects(dir,resources);
  const project = await store.create('auto','五视图');
  await store.importReference(project,path.join(resources,'demo','orange-reference.png'));
  await assert.rejects(store.stage(project), /识别/);
  project.type = 'character';
  for (const angle of angles) {
    project.drawingPlan = {...plan, angle, file:project.reference.file};
    const stage = await store.stage(project);
    if (angle === 'other') assert.equal(stage.sheet,null);
    else assert.deepEqual(await fs.readFile(stage.sheet),await fs.readFile(path.join(resources,'character-views',angle+'.png')));
    assert.deepEqual(await Promise.all(stage.skirtSheets.map(file => fs.readFile(file))), await Promise.all(
      ['skirt-front.png','skirt-profile.png'].map(file => fs.readFile(path.join(resources,'character-views',file)))));
    assert.deepEqual(await fs.readdir(path.dirname(stage.skillPath)),['SKILL.md']);
  }
  project.drawingPlan = {...plan, lowerBodyGarment:'pants', file:project.reference.file};
  assert.deepEqual((await store.stage(project)).skirtSheets,[]);
  assert.equal((await store.stage(project, undefined, {prompt:'角色穿着长裙'})).skirtSheets.length,2);
  for (const type of ['head','faithful','expression','prop','scene']) {
    project.type = type;
    const stage = await store.stage(project);
    assert.equal(stage.sheet,null);
    await fs.access(stage.skillPath);
  }
});
test('far arm remains inspectable behind the torso, poses require child rotations and both hashes', async () => {
  const evidence = {done:[],svgHash:digest(svg),referenceHash:'ref'};
  const {frames,warnings} = await extraViews(svg,list,evidence,pair);
  assert.deepEqual(warnings,[]);
  recordFrames(list,evidence,frames);
  const prepared = {diagnostics:{evidence},svgHash:digest(svg),referenceHash:'ref'};
  const check = () => reviewChecks(list, prepared, {status:'pass'});
  assert.deepEqual(check().checks.missing,['左臂旋转','右臂旋转']);
  const views = list.arms.map(({ids}) => ({kind:'pose', rotations:[
    ...ids.map(layer => ({layer,pivot:[50,30],degrees:40})),
    ...ids.slice(1).map(layer => ({layer,pivot:[50,50],degrees:-30})),
  ]}));
  recordFrames(list,evidence,[{kind:'pose',view:{rotations:views[0].rotations.slice(0,4)}}]);
  assert.equal(check().status,'needs_work');
  recordFrames(list,evidence,(await renderViews(svg,{views})).frames);
  assert.equal(check().status,'pass');
  prepared.svgHash = 'new';
  assert.equal(check().status,'needs_work');
  prepared.svgHash = digest(svg); prepared.referenceHash = 'other';
  assert.equal(check().status,'needs_work');
});
test('missing, empty and disconnected wrists do not pass; cropped arm is exempt', async () => {
  const trimmed = checklist({type:'character',drawingQuality:'standard'}, {image:{},plan:{...plan,leftArm:'none',rightArm:'upper',headBox:[]}});
  assert.deepEqual(trimmed.arms.map(a=>a.ids),[['upper-arm-right']]);
  for (const change of ['id="absent"','id="hand-left" opacity="0"','id="hand-left" transform="translate(30 0)"']) {
    const evidence = {done:[]};
    const result = await extraViews(svg.replace('id="hand-left"',change),{...list,region:[]},evidence,pair);
    assert.ok(result.warnings.length);
    assert.ok(!evidence.done.includes('左臂独显'));
    assert.ok(evidence.done.includes('右臂独显'));
  }
});
test('pose render retains sleeve outside the legacy viewBox', async () => {
  const assets = path.join(resources,'skills','layered-svg-character','assets');
  const old = await fs.readFile(path.join(assets,'character-v3.svg'),'utf8');
  const joints = JSON.parse(await fs.readFile(path.join(assets,'joints.json'),'utf8')).joints['screen-right'];
  const rotations = ['upper-arm','forearm','cuff','hand'].flatMap((part,index) => [joints.shoulder,joints.elbow,joints.wrist]
    .slice(0,index===3 ? 3 : index===0 ? 1 : 2).map((pivot,i)=>({layer:part+'-screen-right',pivot,degrees:[-92,-53,8][i]})));
  const result = await renderViews(old,{views:[{kind:'pose',rotations,box:[480,250,200,500]}]});
  assert.ok(result.frames[0].png.length>2000);
  assert.equal(result.svgHash,digest(old));
});
test('patch replaces one existing group only and rejects stale or unsafe edits', () => {
  const patch = { baseHash:digest(svg), replacements:['<g id="head"><circle cx="42" cy="15" r="14"/></g>'] };
  const revised = replaceGroups(svg,renderArguments(patch));
  checkLayerEdit(readSvg(svg),readSvg(revised),'head');
  assert.throws(() => replaceGroups(revised,patch),/底稿/);
  assert.throws(() => replaceGroups(svg,{...patch,replacements:[...patch.replacements,...patch.replacements]}));
  assert.throws(() => replaceGroups(svg,{...patch,replacements:['<g id="head"><script/></g>']}));
  assert.throws(() => renderArguments({...patch,svg}));
});

test('classification surfaces only the last failure after three isolated attempts', async () => {
  const server = new EventEmitter();
  let starts = 0;
  server.request = async method => {
    if (method === 'thread/start') return { thread: { id: String(++starts) } };
    return { turn: { id: 't', status: starts < 3 ? 'failed' : 'completed', items: [] } };
  };
  await assert.rejects(classifyReference(() => server, '.', { model: 'm', file: 'ref', prompt: '' }), /格式无效/);
  assert.equal(starts, 3);
  assert.equal(server.listenerCount('notification') + server.listenerCount('disconnect'), 0);
});
