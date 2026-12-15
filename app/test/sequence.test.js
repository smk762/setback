import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockersOf, sequenceDecision, sequenceNotes, sequenceOf } from '../src/geo/sequence.js';

const todo = (key, summary = '') => ({ key, summary, status: 'To Do', done: false });
const done = (key) => ({ key, summary: '', status: 'Done', done: true });
const graph = (o) => new Map(Object.entries(o));
const keys = (list) => list.map((b) => b.key);

test('blockers are the inward side of Blocks links, with their status', () => {
  const issue = { fields: { issuelinks: [
    { type: { name: 'Blocks', inward: 'is blocked by' }, inwardIssue: { key: 'W-5', fields: { summary: 'Treat trees', status: { name: 'To Do', statusCategory: { key: 'new' } } } } },
    { type: { name: 'Blocks', inward: 'is blocked by' }, inwardIssue: { key: 'W-2', fields: { summary: 'Close track', status: { name: 'Done', statusCategory: { key: 'done' } } } } },
    { type: { name: 'Blocks', inward: 'is blocked by' }, outwardIssue: { key: 'W-30' } }, // this item blocks W-30: not a blocker
    { type: { name: 'Relates', inward: 'relates to' }, inwardIssue: { key: 'W-9' } },
  ] } };
  assert.deepEqual(blockersOf(issue), [
    { key: 'W-2', summary: 'Close track', status: 'Done', done: true },
    { key: 'W-5', summary: 'Treat trees', status: 'To Do', done: false },
  ]);
  assert.deepEqual(blockersOf({}), []);
});

test('an open blocker holds the job; a done one does not', () => {
  const s = sequenceOf('W-26', graph({ 'W-26': [todo('W-5', 'Treat trees'), done('W-2')], 'W-5': [] }));
  assert.deepEqual(keys(s.waitsFor), ['W-5']);
  assert.deepEqual(s.loop, []);
  assert.deepEqual(sequenceDecision(s), { result: false, errorMessage: 'Waits for W-5 (To Do): Treat trees. Finish that work first, or remove the "is blocked by" link if it no longer applies.' });
  assert.deepEqual(sequenceDecision(sequenceOf('W-26', graph({ 'W-26': [done('W-2')] }))), { result: true });
});

test('A waits for B and B waits for A: neither is held, and both are told', () => {
  const g = graph({ A: [todo('B')], B: [todo('A')] });
  for (const [k, other] of [['A', 'B'], ['B', 'A']]) {
    const s = sequenceOf(k, g);
    assert.deepEqual(s.waitsFor, []);
    assert.deepEqual(keys(s.loop), [other]);
    assert.equal(sequenceDecision(s).result, true);
    assert.deepEqual(sequenceNotes(k, s), [`${k} and ${other} wait for each other, so that link is not enforced. Remove one of the "is blocked by" links.`]);
  }
});

test('a longer ring is not enforced, but a job outside the ring still waits for it', () => {
  // A → B → C → A is a ring. D waits for A and is not part of it.
  const g = graph({ A: [todo('B')], B: [todo('C')], C: [todo('A')], D: [todo('A')] });
  for (const k of ['A', 'B', 'C']) assert.equal(sequenceDecision(sequenceOf(k, g)).result, true);
  const d = sequenceOf('D', g);
  assert.deepEqual(keys(d.waitsFor), ['A']);
  assert.deepEqual(d.loop, []);
});

test('a ring closed by a finished job is no ring', () => {
  const s = sequenceOf('A', graph({ A: [todo('B')], B: [done('A')] }));
  assert.deepEqual(keys(s.waitsFor), ['B']);
});

test('the enforced links always leave some job free to start', () => {
  // Every job waits for two others, rings everywhere. Work through it: finish any job nothing holds, repeat.
  const names = ['A', 'B', 'C', 'D', 'E', 'F'];
  const finished = new Set();
  const g = () => graph(Object.fromEntries(names.map((k, i) => [k, [names[(i + 1) % 6], names[(i + 3) % 6], ...(i ? [names[0]] : [])].filter((b) => b !== k).map((b) => (finished.has(b) ? done(b) : todo(b)))])));
  for (let round = 0; round < names.length; round++) {
    const free = names.find((k) => !finished.has(k) && sequenceDecision(sequenceOf(k, g())).result);
    assert.ok(free, `round ${round}: some unfinished job can start`);
    finished.add(free);
  }
  assert.equal(finished.size, names.length);
});

test('notes name every job waited for', () => {
  const s = { waitsFor: [todo('W-5'), { key: 'W-7', summary: '', status: 'In Progress', done: false }], loop: [] };
  assert.deepEqual(sequenceNotes('W-26', s), ['Held by sequence: W-26 waits for W-5 (To Do) and W-7 (In Progress).']);
  assert.deepEqual(sequenceNotes('W-26', { waitsFor: [], loop: [] }), []);
  assert.match(sequenceDecision(s).errorMessage, /^Waits for W-5 \(To Do\) and 1 more\./);
});
