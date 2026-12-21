import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchAnswer, dispatchPlan, projectSummary } from '../src/geo/dispatch.js';

const clear = { status: 'clear', blockCount: 0, warnCount: 0 };
const warn = { status: 'warn', blockCount: 0, warnCount: 1 };
const blocked = { status: 'blocked', blockCount: 1, warnCount: 0 };
const waits = [{ key: 'W-7', status: 'To Do' }];

test('a job that only waits for other work is held, and the reason never says it can be dispatched', () => {
  for (const p of [clear, warn]) {
    const a = dispatchAnswer(p, waits);
    assert.equal(a.dispatch, 'held');
    assert.equal(a.dispatchReason, 'This job cannot pass the dispatch check: it waits for W-7 (To Do).');
  }
});

test('a blocked job that also waits gives both reasons; a job that waits for nothing keeps the usual sentence', () => {
  assert.equal(dispatchAnswer(blocked, waits).dispatchReason, 'This job cannot pass the dispatch check: 1 blocking finding. It also waits for W-7 (To Do).');
  assert.equal(dispatchAnswer(warn).dispatch, 'can be dispatched');
  assert.match(dispatchAnswer(clear).dispatchReason, /^Nothing in the way/);
});

test('the plan orders ready jobs by due date, then risk, then key', () => {
  const job = (key, o = {}) => ({ key, dueDate: null, risk: null, p: clear, waitsFor: [], ...o });
  const plan = dispatchPlan([
    job('W-10', { dueDate: '2026-12-15', risk: 'High' }), job('W-9', { dueDate: '2026-12-15', risk: 'High' }),
    job('W-1'), job('W-2', { dueDate: '2026-12-15', risk: 'Extreme' }), job('W-3', { dueDate: '2026-12-01', risk: 'Low' }),
    job('W-4', { p: blocked }), job('W-5', { waitsFor: waits }),
  ]);
  assert.deepEqual(plan.ready.map((j) => j.key), ['W-3', 'W-2', 'W-9', 'W-10', 'W-1']);
  assert.deepEqual(plan.held.map((j) => j.key), ['W-4', 'W-5']);
});

test('project list: one row per project, jobs counted by check status, matched by part of the name or key', () => {
  const jobs = [
    { projectKey: 'WORKS', projectName: 'Post-Incident Clean Up', status: 'blocked' },
    { projectKey: 'WORKS', projectName: 'Post-Incident Clean Up', status: 'warn' },
    { projectKey: 'WORKS', projectName: 'Post-Incident Clean Up', status: 'blocked' },
    { projectKey: 'ROADS', projectName: 'Road repairs', status: 'clear' },
    { projectKey: undefined, projectName: 'no project', status: 'clear' },
  ];
  assert.deepEqual(projectSummary(jobs), [
    { projectKey: 'ROADS', projectName: 'Road repairs', jobs: 1, blocked: 0, warn: 0, clear: 1 },
    { projectKey: 'WORKS', projectName: 'Post-Incident Clean Up', jobs: 3, blocked: 2, warn: 1, clear: 0 },
  ]);
  assert.deepEqual(projectSummary(jobs, 'clean up').map((r) => r.projectKey), ['WORKS']);
  assert.deepEqual(projectSummary(jobs, 'works').map((r) => r.projectKey), ['WORKS']);
  assert.deepEqual(projectSummary(jobs, 'bridges'), []);
});
