import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gateDecision } from '../src/geo/gate.js';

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

test('several blocking findings are counted', () => {
  const d = gateDecision({ geometry, findings: [block, { ...block, featureName: 'Site B' }, { ...block, featureName: 'Site C' }] });
  assert.match(d.errorMessage, /212 m² inside Site A and 2 more\./);
});
