import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as turf from '@turf/turf';
import { DECISION_PERMISSIONS, carryClearances, clearFinding, clearanceLine, decisionRefusal, clearedCount, findingRef, howToClear, openBlocks, photoClears, sameFindings, signerIds, unclearFinding, withNames } from '../src/geo/clearance.js';
import { jobProperty, jobStatus } from '../src/geo/job-record.js';
import { dispatchVerdict, gateDecision } from '../src/geo/gate.js';
import { demoLayers } from '../src/geo/layers/index.js';

const layers = new Map(demoLayers.map((l) => [l.id, l]));
const trees = { rule: 'block', kind: 'intersects', layerId: 'ex-hazard-trees', layerName: 'Exercise: fire-damaged trees, not yet assessed', featureName: 'Exercise fire-damaged trees: western track', lengthInsideM: 1155 };
const cordon = { rule: 'block', kind: 'setback', layerId: 'ex-hotspot-cordon', layerName: 'Exercise: hotspot cordon', featureName: 'Exercise hotspot cordon 2', distanceM: 12, bufferM: 30 };
const consult = { rule: 'warn', kind: 'consult', layerId: 'act-heritage-consult', layerName: 'Aboriginal heritage: consult before ground disturbance', advice: 'Consult first.' };
const signed = { by: { accountId: 'abc' }, at: '2026-12-03T02:00:00.000Z', evidence: { attachmentId: '10042', caption: 'Trees assessed, two felled', kind: 'assessment' }, note: '  Checked   against the arborist sheet ' };
const geometry = turf.featureCollection([turf.polygon([[[149.1, -35.3], [149.101, -35.3], [149.101, -35.299], [149.1, -35.3]]])]);

test('only the fire-damaged trees layer can be cleared in the demo; cordons, heritage and consult areas cannot', () => {
  assert.deepEqual(demoLayers.filter((l) => l.clearable).map((l) => l.id), ['ex-hazard-trees']);
  assert.ok(demoLayers.find((l) => l.id === 'ex-hazard-trees').clearBy);
});

test('clearing a fire-damaged trees block records who, when and on which photo, and stops it holding the job', () => {
  const findings = clearFinding([trees, consult], findingRef(trees), signed, layers);
  assert.deepEqual(findings[0].cleared, { by: { accountId: 'abc' }, at: '2026-12-03T02:00:00.000Z', evidence: { attachmentId: '10042', caption: 'Trees assessed, two felled', kind: 'assessment' }, note: 'Checked against the arborist sheet' });
  assert.equal(findings[0].lengthInsideM, 1155); // the finding itself is unchanged
  assert.equal(openBlocks(findings).length, 0);
  assert.equal(clearedCount(findings), 1);
  assert.equal(jobStatus(findings), 'warn'); // the consult warning remains
  assert.deepEqual(gateDecision({ geometry, findings }), { result: true });
  assert.equal(jobStatus([trees, consult]), 'blocked'); // and the original array was not touched
});

test('a job with a second, unclearable block stays blocked after the first is cleared', () => {
  const findings = clearFinding([cordon, trees], findingRef(trees), signed, layers);
  assert.equal(jobStatus(findings), 'blocked');
  const gate = gateDecision({ geometry, findings });
  assert.equal(gate.result, false);
  assert.match(gate.errorMessage, /^Blocked by Exercise: hotspot cordon: 12 m from Exercise hotspot cordon 2/);
  assert.equal(dispatchVerdict('blocked', { blockCount: 1, clearedCount: 1 }), 'This job cannot pass the dispatch check: 1 blocking finding. 1 block was cleared on evidence.');
});

test('a block from a layer that is not clearable is refused, as is a warning or a missing photo', () => {
  assert.throws(() => clearFinding([cordon], findingRef(cordon), signed, layers), /A block from "Exercise: hotspot cordon" cannot be cleared here/);
  assert.throws(() => clearFinding([consult], findingRef(consult), signed, layers), /Only a blocking finding/);
  assert.throws(() => clearFinding([trees], findingRef(trees), { ...signed, evidence: {} }, layers), /field photo that is the evidence/);
  assert.throws(() => clearFinding([trees], findingRef(trees), { ...signed, by: {} }, layers), /signed with your account/);
  // The layer names the kind of photo that is its evidence (#42): an "After works" photo does not clear it.
  assert.throws(() => clearFinding([trees], findingRef(trees), { ...signed, evidence: { ...signed.evidence, kind: 'after' } }, layers),
    /Only a photo of kind "Assessment" can clear a block from .*This one is "After works"\./);
  assert.throws(() => clearFinding([trees], { layerId: 'ex-hazard-trees', featureName: 'another zone' }, signed, layers), /not on this job any more/);
  const once = clearFinding([trees], findingRef(trees), signed, layers);
  assert.throws(() => clearFinding(once, findingRef(trees), signed, layers), /already been cleared/);
});

test('withdrawing a clearance makes the finding block again', () => {
  const cleared = clearFinding([trees], findingRef(trees), signed, layers);
  const back = unclearFinding(cleared, findingRef(trees));
  assert.equal(back[0].cleared, undefined);
  assert.equal(jobStatus(back), 'blocked');
  assert.throws(() => unclearFinding(back, findingRef(trees)), /no clearance to withdraw/);
});

test('the Jira property counts a cleared block separately and carries the clearance by account id, with no name', () => {
  const findings = clearFinding([trees, consult], findingRef(trees), signed, layers);
  const p = jobProperty({ geometry, findings, savedAt: 'x' });
  assert.deepEqual([p.status, p.blockCount, p.warnCount, p.clearedCount], ['warn', 0, 1, 1]);
  assert.deepEqual(p.findings[0].cleared, { accountId: 'abc', at: '2026-12-03T02:00:00.000Z', attachmentId: '10042', caption: 'Trees assessed, two felled', kind: 'assessment', note: 'Checked against the arborist sheet' });
  assert.ok(!JSON.stringify(p).includes('Planner One')); // names are looked up from Jira, never stored
  assert.equal(dispatchVerdict(p.status, p), 'This job can be dispatched. Read the warning first. 1 block was cleared on evidence.');
  assert.equal(clearanceLine(withNames(findings, new Map([['abc', 'Planner One']]))[0].cleared), 'Cleared by Planner One, 2026-12-03T02:00:00.000Z, on the Assessment photo "Trees assessed, two felled". Checked against the arborist sheet');
});

test('what would clear a block: the layer\'s requirement for a clearable layer, a plain no for the rest', () => {
  assert.match(howToClear(trees, layers.get('ex-hazard-trees')), /An assessment of the fire-damaged trees in the zone, with a field photo as evidence\. The photo's kind must be "Assessment"\./);
  assert.match(howToClear({ rule: 'block', layerId: 'ex-hotspot-cordon' }, layers.get('ex-hotspot-cordon')), /^Cannot be cleared in the app\./);
  assert.match(howToClear({ rule: 'block', layerId: 'gone' }, undefined), /^Cannot be cleared in the app\./);
  assert.equal(howToClear({ rule: 'warn', layerId: 'ex-hazard-trees' }, layers.get('ex-hazard-trees')), null);
  assert.equal(howToClear({ ...trees, cleared: { by: 'A Planner' } }, layers.get('ex-hazard-trees')), null);
});

test('a re-check keeps a clearance whose finding is still there and drops one whose finding is gone', () => {
  const signed = { by: { accountId: 'a1' }, at: '2026-12-02T03:00:00.000Z', evidence: { attachmentId: '10001', caption: 'Trees assessed' } };
  const before = [{ ...trees, cleared: signed }, { rule: 'warn', layerId: 'ex-unstable-slopes', featureName: 'Exercise unstable slope: west face' }];
  // Same shape, same layers, a new measurement: the clearance stays with the finding.
  const same = carryClearances(before, [{ ...trees, lengthInsideM: 1156 }, before[1]]);
  assert.equal(same.dropped, 0);
  assert.deepEqual(same.findings[0].cleared, signed);
  assert.equal(same.findings[0].lengthInsideM, 1156);
  assert.equal(same.findings[1].cleared, undefined);
  // The feature was renamed, so the old finding is gone: nothing is cleared, and the loss is counted.
  const renamed = carryClearances(before, [{ ...trees, featureName: 'Exercise fire-damaged trees: a new name' }]);
  assert.equal(renamed.dropped, 1);
  assert.equal(openBlocks(renamed.findings).length, 1);
  // A finding that no longer blocks does not inherit a clearance.
  assert.equal(carryClearances(before, [{ ...trees, rule: 'warn' }]).findings[0].cleared, undefined);
  assert.deepEqual(carryClearances(undefined, [trees]), { findings: [trees], dropped: 0 });
});

test('sameFindings: key order, missing values and clearances do not count; a changed name or measure does', () => {
  const a = [{ rule: 'block', layerId: 'x', featureName: 'Zone A', lengthInsideM: 1155, bufferM: undefined }];
  const stored = [{ lengthInsideM: 1155, featureName: 'Zone A', layerId: 'x', rule: 'block', bufferM: null, cleared: { by: 'p' } }];
  assert.equal(sameFindings(a, stored), true);
  assert.equal(sameFindings(a, [{ ...stored[0], featureName: 'Zone B' }]), false);
  assert.equal(sameFindings(a, [{ ...stored[0], lengthInsideM: 1156 }]), false);
  assert.equal(sameFindings(a, []), false);
  assert.equal(sameFindings(null, []), true);
});

test('names are looked up for display: the name Jira gives first, then a name stored by an older version, else "a Jira user"', () => {
  const cleared = clearFinding([trees], findingRef(trees), signed, layers);
  assert.deepEqual(signerIds([...cleared, consult, ...cleared]), ['abc']);
  assert.equal(withNames(cleared, new Map([['abc', 'Planner One']]))[0].cleared.by.name, 'Planner One');
  assert.equal(withNames(cleared, new Map())[0].cleared.by.name, 'a Jira user');
  // A record from before the lookup: the app's form kept { accountId, name }, the property kept the name in `by`.
  const old = [{ ...trees, cleared: { by: { accountId: 'abc', name: 'Old Name' }, at: 'x' } }];
  assert.equal(withNames(old, new Map())[0].cleared.by.name, 'Old Name');
  assert.equal(withNames(old, new Map([['abc', 'New Name']]))[0].cleared.by.name, 'New Name');
  assert.deepEqual(withNames([{ ...trees, cleared: { by: 'Old Name', at: 'x' } }], new Map())[0].cleared.by, { accountId: '', name: 'Old Name' });
  assert.deepEqual(withNames([{ ...trees, cleared: { accountId: 'abc', at: 'x' } }], new Map([['abc', 'P']]))[0].cleared.by, { accountId: 'abc', name: 'P' });
});

test('a re-check drops a stored name from an older clearance and keeps only the account id', () => {
  const old = [{ ...trees, cleared: { by: { accountId: 'abc', name: 'Old Name' }, at: 'x' } }];
  const { findings } = carryClearances(old, [trees]);
  assert.deepEqual(findings[0].cleared.by, { accountId: 'abc' });
});

test('a clearance carries to one finding only, even when two findings look alike', () => {
  const twin = { ...trees };
  const before = [{ ...trees, cleared: { by: { accountId: 'a1' }, at: '2026-12-10T00:00:00Z', evidence: { attachmentId: '1', caption: 'Assessed' } } }];
  const { findings, dropped } = carryClearances(before, [trees, twin]);
  assert.equal(findings.filter((f) => f.cleared).length, 1);
  assert.equal(jobStatus(findings), 'blocked');
  assert.equal(dropped, 0);
});

test('a decision is refused before anything is posted unless Jira says the user may both edit and comment', () => {
  const may = (on) => ({ havePermission: on });
  assert.deepEqual(DECISION_PERMISSIONS, ['EDIT_ISSUES', 'ADD_COMMENTS']);
  assert.equal(decisionRefusal({ EDIT_ISSUES: may(true), ADD_COMMENTS: may(true) }, 'WORKS-1'), null);
  assert.match(decisionRefusal({ EDIT_ISSUES: may(false), ADD_COMMENTS: may(true) }, 'WORKS-1'), /Edit issues permission on WORKS-1/);
  assert.match(decisionRefusal({ EDIT_ISSUES: may(true), ADD_COMMENTS: may(false) }, 'WORKS-1'), /permission to comment on WORKS-1/);
  assert.match(decisionRefusal({ EDIT_ISSUES: may(true) }, 'WORKS-1'), /comment/); // a permission Jira did not answer counts as no
  assert.match(decisionRefusal(undefined, 'WORKS-1'), /Edit issues/);
});

test('a new photo: an Assessment photo can clear the trees block; another kind is told the kind it needs', () => {
  const second = { ...trees, featureName: 'Exercise fire-damaged trees: summit road' };
  const findings = [trees, second, cordon, consult];
  assert.deepEqual(photoClears(findings, 'assessment', layers), { ready: [{ layerName: trees.layerName }], otherKind: [] });
  assert.deepEqual(photoClears(findings, 'damage', layers), { ready: [], otherKind: [{ layerName: trees.layerName, clearKind: 'assessment' }] });
  // A block already cleared, a cordon and a consult area give nothing to say.
  assert.deepEqual(photoClears([{ ...trees, cleared: signed }, cordon, consult], 'assessment', layers), { ready: [], otherKind: [] });
  assert.deepEqual(photoClears(undefined, 'assessment', layers), { ready: [], otherKind: [] });
  // A clearable layer that names no kind takes a photo of any kind.
  const anyKind = new Map([['x', { id: 'x', clearable: true }]]);
  assert.deepEqual(photoClears([{ rule: 'block', layerId: 'x', layerName: 'X' }], 'other', anyKind), { ready: [{ layerName: 'X' }], otherKind: [] });
});
