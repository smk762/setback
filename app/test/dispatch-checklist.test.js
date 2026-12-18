import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchChecklist, kindToClear } from '../src/geo/dispatch.js';

const layers = new Map([
  ['ex-hazard-trees', { id: 'ex-hazard-trees', clearable: true, clearKind: 'assessment' }],
  ['ex-cordon', { id: 'ex-cordon', rule: 'block' }],
  ['any-photo', { id: 'any-photo', clearable: true }],
]);
const trees = { rule: 'block', layerId: 'ex-hazard-trees', layerName: 'Tree fall hazard', featureName: 'Fire-damaged trees: summit road' };
const cordon = { rule: 'block', layerId: 'ex-cordon', layerName: 'Hotspot cordon', featureName: 'Hotspot cordon 2' };
const warning = { rule: 'warn', layerId: 'ex-assets', layerName: 'Assets', featureName: 'Gate 4' };
const cleared = { ...trees, cleared: { by: { accountId: 'a', name: 'Pat Planner' }, at: '2026-12-18T01:00:00Z', evidence: { attachmentId: '9', caption: 'Summit road: trees assessed', kind: 'assessment' } } };
const lines = (c) => c.items.map((i) => `${i.done === true ? 'x' : i.done === false ? 'o' : '-'} ${i.text}${i.way ? ` | ${i.way}` : ''}`);

test('a clearable block and a cordon: each line gives its own way out', () => {
  const c = dispatchChecklist({ findings: [trees, cordon], layers, photos: [] });
  assert.equal(c.holds, 2);
  assert.equal(c.summary, '2 holds left: Tree fall hazard and Hotspot cordon.');
  assert.deepEqual(lines(c), [
    'o Tree fall hazard · Fire-damaged trees: summit road | Needs an Assessment photo from this work item: none has arrived yet.',
    'o Hotspot cordon · Hotspot cordon 2 | Cannot be cleared on evidence: change the job area, or wait for the layer to change.',
  ]);
  assert.equal(c.items[0].finding, 0);
  assert.equal(c.items[0].action, undefined);
});

test('a photo of the right kind offers the clearance; photos of another kind are counted', () => {
  const ready = dispatchChecklist({ findings: [trees], layers, photos: [{ kind: 'damage' }, { kind: 'assessment' }] });
  assert.equal(ready.items[0].way, 'An Assessment photo from this work item has arrived: a planner can accept it as cleared.');
  assert.equal(ready.items[0].action, 'clear');
  const wrong = dispatchChecklist({ findings: [trees], layers, photos: [{ kind: 'damage' }] });
  assert.equal(wrong.items[0].way, 'Needs an Assessment photo from this work item: it has 1 photo, none of that kind.');
  const anyKind = dispatchChecklist({ findings: [{ ...trees, layerId: 'any-photo' }], layers, photos: [] });
  assert.equal(anyKind.items[0].way, 'Needs a field photo from this work item: none has arrived yet.');
});

test('after the trees are cleared: that line is ticked, the cordon still holds', () => {
  const c = dispatchChecklist({ findings: [cleared, cordon], layers });
  assert.equal(c.summary, '1 hold left: Hotspot cordon.');
  assert.deepEqual(lines(c), [
    'x Tree fall hazard · Fire-damaged trees: summit road | Cleared by Pat Planner on the Assessment photo "Summit road: trees assessed".',
    'o Hotspot cordon · Hotspot cordon 2 | Cannot be cleared on evidence: change the job area, or wait for the layer to change.',
  ]);
});

test('the sequence: an open blocker holds, a finished one is ticked, a loop is a note', () => {
  const sequence = { waitsFor: [{ key: 'KAN-9', status: 'To Do' }], done: [{ key: 'KAN-2', status: 'Done' }], loop: [{ key: 'KAN-3', status: 'To Do' }] };
  const c = dispatchChecklist({ findings: [trees], layers, photos: [{ kind: 'damage' }], sequence, key: 'KAN-10' });
  assert.equal(c.summary, '2 holds left: Tree fall hazard and KAN-9.');
  assert.deepEqual(lines(c).slice(1), [
    'o Waits for KAN-9 (To Do) | Finish it first.',
    'x Waits for KAN-2 (Done) | Finished.',
    '- KAN-10 and KAN-3 wait for each other | That link is not enforced. Remove one of the "is blocked by" links.',
  ]);
  assert.equal(c.items[1].key, 'KAN-9');
});

test('warnings are listed without a tick and hold nothing', () => {
  const c = dispatchChecklist({ findings: [warning, { ...warning, featureName: 'Gate 5' }], layers });
  assert.equal(c.holds, 0);
  assert.equal(c.summary, 'Ready to dispatch: nothing holds this job.');
  assert.deepEqual(lines(c), ['- 2 warnings: read before dispatch']);
  assert.equal(dispatchChecklist({}).summary, 'Ready to dispatch: nothing holds this job.');
});

test('no location: the one thing to do is draw it; findings are not read', () => {
  const c = dispatchChecklist({ located: false, findings: [cordon], layers, sequence: { waitsFor: [{ key: 'KAN-9', status: 'To Do' }] } });
  assert.equal(c.summary, '2 holds left: no job location and KAN-9.');
  assert.deepEqual(lines(c), ["o No job location | Draw the job's location.", 'o Waits for KAN-9 (To Do) | Finish it first.']);
});

test('the same layer twice is named once with its count; part numbers are kept', () => {
  const c = dispatchChecklist({ findings: [{ ...cordon, part: 1 }, { ...cordon, part: 2, featureName: 'Hotspot cordon 3' }], layers });
  assert.equal(c.summary, '2 holds left: Hotspot cordon (2).');
  assert.equal(c.items[1].text, 'Hotspot cordon · Hotspot cordon 3 · shape 2');
});

test('the counts agree with the gate: a block cleared on evidence never holds', () => {
  for (const findings of [[trees, cordon], [cleared, cordon], [cleared], [warning]]) {
    const open = findings.filter((f) => f.rule === 'block' && !f.cleared).length;
    assert.equal(dispatchChecklist({ findings, layers }).holds, open);
  }
});

test('the kind to preselect comes from the first open block that asks for one', () => {
  assert.deepEqual(kindToClear([cordon, trees], layers), { kind: 'assessment', layerName: 'Tree fall hazard', needed: 'an Assessment photo' });
  assert.equal(kindToClear([cleared, cordon], layers), null);
  assert.equal(kindToClear([{ ...trees, layerId: 'any-photo' }], layers), null);
  assert.equal(kindToClear(null, layers), null);
});
