import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchVerdict, evidenceDecision, gateDecision } from '../src/geo/gate.js';

const geometry = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [149.16, -35.27] } };
const block = { rule: 'block', kind: 'intersects', layerName: 'Heritage sites', featureName: 'Site A', overlapM2: 212 };
const warn = { rule: 'warn', kind: 'setback', layerName: 'Streams', featureName: 'Creek', distanceM: 9.6, bufferM: 20 };

test('a job with no saved location cannot be scheduled', () => {
  for (const job of [null, undefined, {}, { findings: [] }, { geometry: { type: 'FeatureCollection', features: [] } }]) {
    const d = gateDecision(job);
    assert.equal(d.result, false);
    assert.match(d.errorMessage, /no job location/);
  }
});

test('warnings and a clear check pass the gate', () => {
  assert.deepEqual(gateDecision({ geometry, findings: [] }), { result: true });
  assert.deepEqual(gateDecision({ geometry, findings: [warn] }), { result: true });
});

test('a blocking finding fails the gate and the message cites layer, feature and measure', () => {
  const d = gateDecision({ geometry, findings: [block, warn] });
  assert.equal(d.result, false);
  assert.equal(
    d.errorMessage,
    'Blocked by Heritage sites: 212 m² inside Site A. Change the job area in "Location & constraints" to clear it.',
  );
});

test('a block from a clearable layer says it can be cleared on evidence; a mix says which way for each', () => {
  const trees = { ...block, layerId: 'trees', layerName: 'Tree fall hazard', featureName: 'Fire-damaged trees' };
  const clearable = (f) => f.layerId === 'trees';
  assert.equal(
    gateDecision({ geometry, findings: [trees] }, clearable).errorMessage,
    'Blocked by Tree fall hazard: 212 m² inside Fire-damaged trees. A planner can clear it on evidence with "Accept as cleared…" on the job\'s card on the Field map, or in "Location & constraints".',
  );
  assert.match(gateDecision({ geometry, findings: [trees, { ...trees, featureName: 'Other trees' }] }, clearable).errorMessage, /can clear these on evidence/);
  assert.match(
    gateDecision({ geometry, findings: [block, trees] }, clearable).errorMessage,
    /and 1 more\. Change the job area in "Location & constraints"; 1 of these can be cleared on evidence there, the rest cannot\.$/,
  );
});

test('several blocking findings are counted', () => {
  const d = gateDecision({ geometry, findings: [block, { ...block, featureName: 'Site B' }, { ...block, featureName: 'Site C' }] });
  assert.match(d.errorMessage, /212 m² inside Site A and 2 more\./);
});

test('dispatchVerdict gives one sentence per status, with the right count and plural', () => {
  assert.equal(dispatchVerdict('blocked', { blockCount: 1, warnCount: 2 }), 'This job cannot pass the dispatch check: 1 blocking finding.');
  assert.equal(dispatchVerdict('blocked', { blockCount: 3 }), 'This job cannot pass the dispatch check: 3 blocking findings.');
  assert.equal(dispatchVerdict('warn', { warnCount: 1 }), 'This job can be dispatched. Read the warning first.');
  assert.equal(dispatchVerdict('warn', { warnCount: 4 }), 'This job can be dispatched. Read the 4 warnings first.');
  assert.equal(dispatchVerdict('clear'), 'Nothing in the way: this job can be dispatched.');
});

test('evidence: an "After works" photo still attached to the work item passes', () => {
  const after = { attachmentId: '10', kind: 'after' };
  const hazard = { attachmentId: '11', kind: 'hazard' };
  assert.deepEqual(evidenceDecision([hazard, after], ['10', 11]), { result: true });
  assert.deepEqual(evidenceDecision([after], [10]), { result: true }); // Jira's ids may arrive as numbers
});

test('evidence: no photo, the wrong kind, or a picture since deleted holds the job and says why', () => {
  const after = { attachmentId: '10', kind: 'after' };
  const hazard = { attachmentId: '11', kind: 'hazard' };
  const none = evidenceDecision([], []);
  assert.equal(none.result, false);
  assert.equal(none.errorMessage, 'No evidence from the crew yet: add a field photo of kind "After works" to this work item with "Add photo" in "Location & constraints".');
  assert.match(evidenceDecision([hazard], ['11']).errorMessage, /It has 1 field photo, but none of that kind\.$/);
  assert.equal(evidenceDecision([after], []).result, false); // the attachment was deleted in Jira
  assert.equal(evidenceDecision().result, false);
});
