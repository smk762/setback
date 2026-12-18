import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobsCollection } from '../src/geo/export.js';
import { cleanFeatures } from '../src/geo/site-layers.js';

const square = { type: 'Polygon', coordinates: [[[149.17, -35.26], [149.171, -35.26], [149.171, -35.259], [149.17, -35.259], [149.17, -35.26]]] };
const track = { type: 'LineString', coordinates: [[149.16, -35.25], [149.165, -35.252]] };
const fc = (...geoms) => ({ type: 'FeatureCollection', features: geoms.map((geometry) => ({ type: 'Feature', properties: {}, geometry })) });

const jobs = [
  {
    key: 'KAN-5', summary: 'Western Walking Track: clear fallen trees', url: 'https://example.test/browse/KAN-5',
    status: 'blocked', risk: 'High', workflowStatus: 'To Do', dueDate: '2027-01-01', ref: 'R02', findingsTotal: 3, geometryToleranceM: 5,
    findings: [
      { rule: 'block', kind: 'intersects', layerName: 'Tree fall hazard', featureName: 'Zone 3', overlapM2: 1250, cleared: { by: 'x' } },
      { rule: 'warn', kind: 'setback', layerName: 'Historic heritage', featureName: 'Old hut', distanceM: 42, bufferM: 50 },
    ],
    geojson: fc(square, track),
  },
  { key: 'KAN-6', summary: 'Unplaced job', status: 'unplaced', findingsTotal: 0, findings: [], geojson: null },
  { key: 'KAN-7', summary: null, status: 'clear', findingsTotal: 0, findings: [], geojson: fc(track) },
];

test('jobsCollection writes one feature per part, with the job attributes flat', () => {
  const { collection, jobs: n, left } = jobsCollection(jobs);
  assert.equal(collection.type, 'FeatureCollection');
  assert.equal(n, 2);
  assert.equal(left, 1); // KAN-6 has no location
  assert.equal(collection.features.length, 3);
  const [a, b, c] = collection.features;
  assert.deepEqual(a.geometry, square);
  assert.deepEqual(b.geometry, track);
  assert.equal(a.properties.name, 'KAN-5: Western Walking Track: clear fallen trees');
  assert.equal(a.properties.check, 'Blocked');
  assert.equal(a.properties.risk, 'High');
  assert.equal(a.properties.status, 'To Do');
  assert.equal(a.properties.due, '2027-01-01');
  assert.equal(a.properties.register_ref, 'R02');
  assert.equal(a.properties.findings, 3);
  assert.deepEqual([a.properties.part, a.properties.parts, b.properties.part], [1, 2, 2]);
  assert.equal(a.properties.simplified_m, 5); // the stored shape was simplified to fit, and the file says so
  assert.equal(a.properties.findings_text,
    'Tree fall hazard: 1,250 m² inside Zone 3 [block, cleared]; Historic heritage: 42 m from Old hut (setback 50 m) [warn]; and 1 more (open the work item)');
  assert.equal(c.properties.name, 'KAN-7');
  assert.equal(c.properties.check, 'Clear');
  assert.equal(c.properties.findings_text, '');
  assert.equal(c.properties.simplified_m, null);
  for (const f of collection.features) for (const v of Object.values(f.properties)) assert.ok(v === null || typeof v !== 'object');
});

test('jobsCollection of nothing is an empty collection', () => {
  assert.deepEqual(jobsCollection([]).collection.features, []);
  assert.equal(jobsCollection(undefined).jobs, 0);
});

test('the exported file uploads as a Map data layer, named by job', () => {
  const { collection } = jobsCollection(jobs);
  const cleaned = cleanFeatures(collection.features);
  assert.equal(cleaned.length, 3);
  assert.equal(cleaned[0].properties.name, 'KAN-5: Western Walking Track: clear fallen trees');
});
