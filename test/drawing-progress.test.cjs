const test = require('node:test');
const assert = require('node:assert/strict');
const { estimate, trackPhase, progressInfo } = require('../ui/drawing-progress.cjs');

test('estimated progress cannot reach the next milestone by time alone', () => {
  for (const [phase, cap] of Object.entries({ connecting: 5, drawing: 29, drafting: 79, rendering: 85,
    reviewing: 93, checkingRevision: 97, verifying: 97, validating: 99 })) {
    assert.equal(estimate({ phase, phaseStartedAt: 1000 }, 99999999), cap, phase);
  }
  assert.equal(progressInfo({ version: { number: 1 } }).value, 100);
  assert.equal(progressInfo({ version: { number: 1, review: { status: 'needs_work' } } }).state, 'attention');
  assert.equal(progressInfo({ task: { phase: 'queued' }, queuePosition: 3 }).detail, '第 3 位');
  assert.equal(progressInfo({ pinned: {}, version: { number: 1 } }).value, undefined);
});

test('review loops, pauses and reconnects freeze or advance within one job', () => {
  const task = { runId: 'a', phase: 'drafting', phaseStartedAt: 1000, startedAt: 500 };
  const before = estimate(task, 100000);
  const wait = trackPhase(task, { ...task, phaseStartedAt: 100000, waitPhase: 'retrying' }, 100000);
  assert.equal(estimate(wait, 1000000), before);
  const paused = { status: 'interrupted', frozenProgress: before };
  assert.equal(progressInfo({ task: paused, recovery: { phase: 'drawing' } }, 500000).value, before);
  const reviewed = trackPhase(wait, { ...task, phase: 'checkingRevision' }, 1000000);
  const retry = trackPhase(reviewed, task, 1000000);
  assert.ok(estimate(retry, 2000000) >= 94);
  const next = trackPhase(retry, { runId: 'b', phase: 'drawing' }, 2000000);
  assert.equal(estimate(next, 2000000), 5);
});

test('progress describes the area being shown and retires expired hints', () => {
  const task = { phase: 'drafting', history: { steps: [{}, {}] } };
  const focus = { at: 1000, label: '左臂', nextLabel: '右腿' };
  const detail = time => progressInfo({ task, focus }, time).detail;
  assert.equal(detail(2000), '刚更新 · 左臂');
  assert.equal(detail(9000), '下一处 · 右腿');
  assert.equal(detail(60000), '已保存 2 份稿件');
  assert.equal(progressInfo({ task, focus, pinned: {} }, 9000).detail, '正在查看历史稿');
  assert.equal(progressInfo({ recovery: { reason: 'quota', phase: 'drafting' } }, 1000).detail, '额度不足');
  assert.equal(progressInfo({ resultError: true, version: { number: 2 } }, 1000).state, 'attention');
});
