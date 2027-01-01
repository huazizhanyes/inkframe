const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { withWorkbench } = require('./drawing-ui-fixture.cjs');
const { digest } = require('../desktop/drawing-review.cjs');

async function until(read, ready, label, timeout = 16500) {
  const stop = Date.now() + timeout;
  do {
    const value = await read();
    if (ready(value)) return value;
    await delay(60);
  } while (Date.now() < stop);
  assert.fail('Timeout waiting for ' + label);
}

withWorkbench(async (store, resources) => {
  const file = path.join(resources, 'demo', 'orange-reference.png');
  await store.create('prop', '故障验收');
  const svg = await fs.readFile(path.join(resources, 'demo', 'orange.svg'), 'utf8');
  return { file, svg };
}, async ({ app, page, store, fixture: { file, svg } }) => {
  const model = 'gpt-6.2-sol';
  const hash = digest(svg);
  await page.getByRole('heading', { name: '故障验收', exact: true }).waitFor();
  await page.evaluate(model => window.workbench.verify(model), model);
  const call = (method, ...args) => app.evaluate((_, [name, args]) => globalThis.inkframeDrawingMock[name](...args), [method, args]);
  const flags = updates => app.evaluate((_, updates) => { Object.assign(globalThis.inkframeDrawingMock, updates); }, updates);
  const turns = () => app.evaluate(() => Object.keys(globalThis.inkframeDrawingMock.turns).length);
  const read = id => store.get(id);
  const submitted = (id, last) => until(() => read(id), p => p.drawingRetry?.reason === 'pending'
    && p.drawingRetry.turn && p.drawingRetry.turn !== last, 'submitted after ' + last).then(p => p.drawingRetry);
  const stopped = id => until(() => read(id), p => p.drawingRetry?.autoResume === false, 'stop');
  const released = id => until(() => page.evaluate(() => window.workbench.tasks().then(list => list.map(t => t.id))),
    ids => !ids.includes(id), 'release of ' + id, 8000);
  const start = async (name, source = file) => {
    const id = await page.evaluate(async ({ file, name, model }) => {
      const api = window.workbench;
      const { id } = await api.create({ type: 'prop', name });
      await api.reference({ id, file });
      const p = (await api.projects()).find(p => p.id === id);
      await api.run({ id, model, prompt: '', effort: 'high',
        draft: { file: p.reference.file, target: 'prop', connectionId: 'local' } });
      return id;
    }, { name, file: source, model });
    return { id, first: await submitted(id) };
  };
  const render = async args => {
    const response = await call('render', args);
    const receipt = JSON.parse(response.contentItems[0].text.split('\n')[0]);
    assert.equal(response.success, true, receipt.error?.message);
    return receipt;
  };
  const draft = async () => {
    const receipt = await render({ svg, previewOnly: true });
    assert.equal(receipt.svgHash, hash);
    assert.equal(receipt.nextAction, 'end_turn');
  };
  const refine = async (id, first) => {
    await draft();
    await call('finish', 'completed', false, null, false, { stage: 'draft', svgHash: hash });
    const second = await submitted(id, first.turn);
    assert.equal(second.thread, first.thread);
    const input = await app.evaluate((_, turn) => globalThis.inkframeDrawingMock.turns[turn].items[0].content, second.turn);
    assert.match(input[0].text, /第2阶段/);
    assert.ok(!input.some(item => item.type === 'localImage'));
    return second;
  };
  {
    const { id, first } = await start('413 恢复同一草稿');
    const second = await refine(id, first);
    const count = await turns();
    await call('notifyError', { httpConnectionFailed: { httpStatusCode: 413 } }, true, 'Payload Too Large');
    const next = await submitted(id, second.turn);
    assert.equal(next.compact, true);
    assert.notEqual(next.thread, first.thread);
    assert.equal(next.historyId, first.historyId);
    assert.equal(next.candidate, 'turn-' + hash + '.svg');
    assert.equal((await render({ read: 'svg', baseHash: hash })).source, svg);
    assert.equal((await read(id)).drawingThreads.find(t => t.id === first.thread)?.superseded, true);
    await call('failTurn', 413);
    const p = await stopped(id);
    assert.equal(p.drawingRetry.reason, 'oversize');
    assert.equal(p.drawingRetry.retries, 1);
    assert.equal((await store.recoveryArtwork(p)).svgHash, hash);
    await released(id);
    assert.equal(await turns(), count + 1);
    await fs.rm(path.join(store.directory(id), 'recovery', next.candidate));
    assert.equal((await store.recoveryArtwork(p)).svgHash, hash);
    await page.evaluate(id => window.workbench.continue({ id }), id);
    await submitted(id, next.turn);
    assert.equal((await render({ read: 'svg' })).source, svg);
    await call('failTurn', 413);
    await released(id);
    console.log('413 resets context once, preserving the exact draft and recovering a missing file from history.');
  }
  for (const [code, reason] of [[400, 'other'], [401, 'credentials'], [402, 'quota'], [403, 'credentials'], [422, 'other']]) {
    const { id } = await start('拒绝 ' + code);
    const count = await turns();
    await call('notifyError', { httpConnectionFailed: { httpStatusCode: code } }, true, 'Request failed');
    const p = await stopped(id);
    assert.equal(p.drawingRetry.reason, reason);
    assert.equal(p.drawingRetry.retries, 0);
    await released(id);
    assert.equal(await turns(), count);
  }
  console.log('Permanent rejections stop without a resubmission.');
  {
    const { id, first } = await start('回执丢失后发现 413');
    await draft();
    await flags({ loseNextResponse: true });
    await call('finish', 'completed', false, null, false, { stage: 'draft', svgHash: hash });
    await until(() => app.evaluate(() => !!globalThis.inkframeDrawingMock.dropResponse), Boolean, 'lost acknowledgement');
    const count = await turns();
    await call('failTurn', 413, true);
    await call('dropResponse');
    const compact = await submitted(id, first.turn);
    assert.equal(compact.compact, true);
    assert.notEqual(compact.thread, first.thread);
    assert.equal(compact.retries, 1);
    assert.equal(await turns(), count + 1);
    assert.equal((await render({ read: 'svg' })).source, svg);
    await call('finish', 'completed');
    await released(id);
    assert.equal((await read(id)).versions.length, 1);
    console.log('A lost acknowledgement followed by a confirmed 413 uses just one compact resubmission.');
  }
  {
    const { id, first } = await start('新会话保存失败');
    const second = await refine(id, first);
    const count = await turns();
    await flags({ failRestart: true });
    await call('failTurn', 413);
    await released(id);
    const retained = await read(id);
    assert.equal(retained.drawingThread.id, first.thread);
    assert.equal(retained.drawingRetry.thread, first.thread);
    assert.equal(retained.drawingRetry.turn, second.turn);
    assert.equal((await store.recoveryArtwork(retained)).svgHash, hash);
    assert.equal(await turns(), count);
    await page.evaluate(id => window.workbench.continue({ id }), id);
    const fresh = await submitted(id, second.turn);
    assert.notEqual(fresh.thread, first.thread);
    assert.equal(fresh.compact, true);
    await call('finish', 'completed');
    await released(id);
    assert.equal((await read(id)).versions.length, 1);
    console.log('A failed thread switch preserves the old binding and can be safely retried.');
  }
  {
    const { id, first } = await start('连续断流');
    let turn = await refine(id, first);
    const count = await turns();
    for (let n = 1; n <= 3; n++) {
      await call('failTurn');
      turn = await submitted(id, turn.turn);
      assert.equal(turn.retries, n);
      assert.equal(turn.thread, first.thread);
      assert.equal((await render({ read: 'svg' })).source, svg);
    }
    await call('failTurn');
    assert.equal((await stopped(id)).drawingRetry.reason, 'temporary');
    await released(id);
    assert.equal(await turns(), count + 3);
    console.log('Repeated disconnects are bounded, all three retries retain the original draft.');
  }
  {
    const { id, first } = await start('暂停时上游无响应');
    await draft();
    await flags({ stallInterrupt: true });
    const started = Date.now();
    await page.evaluate(id => window.workbench.stop({ id }), id);
    await released(id);
    assert.ok(Date.now() - started >= 3900 && Date.now() - started < 8000, 'bounded pause without acknowledgement');
    const p = await read(id);
    assert.equal(p.drawingRetry.uncertain, true);
    assert.equal((await store.pausedArtwork(p, hash)).svg, svg);
    await page.evaluate(args => window.workbench['adopt-drawing'](args), { id, hash });
    const adopted = await read(id);
    assert.equal(adopted.drawingRetry, undefined);
    assert.equal(adopted.versions.length, 1);
    assert.equal(adopted.versions[0].turn, first.turn);
    assert.equal(adopted.versions[0].review.status, 'unreviewed');
    assert.equal((await store.view(adopted, adopted.versions[0].id)).svg, svg);
    assert.equal(adopted.drawingThread, undefined);
    assert.ok(adopted.drawingThreads.some(t => t.id === first.thread && t.superseded));
    const version = adopted.versions[0].id;
    await page.evaluate(args => window.workbench.run(args), { id, model, version, refine: true, prompt: '继续复核' });
    const fresh = await submitted(id, first.turn);
    assert.notEqual(fresh.thread, first.thread);
    assert.equal(fresh.review, 'inspect');
    assert.equal((await render({ read: 'svg' })).source, svg);
    await app.evaluate((_, { turn, svg }) => globalThis.inkframeDrawingMock.finishById[turn]('completed', false,
      null, false, { status: 'pass' }, svg.replace('paper', 'late')), { turn: first.turn, svg });
    await flags({ stallInterrupt: false });
    await delay(300);
    assert.equal((await read(id)).drawingRetry.turn, fresh.turn);
    await call('finish', 'completed', false, null, false, { status: 'pass', notes: '复核完成', svgHash: hash });
    await released(id);
    const reviewed = await read(id);
    assert.equal(reviewed.versions.length, 2);
    assert.equal(reviewed.versions[0].parent, version);
    assert.equal((await store.view(reviewed, version)).svg, svg);
    console.log('A late completion cannot overwrite the adopted snapshot or interfere with its next review.');
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
