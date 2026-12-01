import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as turf from '@turf/turf';
import { checkJob, checkJobParts, describe, distanceM, findClashes, indexLayer, lengthInsideM } from '../src/geo/checks.js';

// Build shapes in metres around Wellington using turf's own earth radius, so expected values are exact-ish.
const ORIGIN = [174.78, -41.29];
const M = 111_195; // metres per degree of latitude (turf radius)
const cos = Math.cos((ORIGIN[1] * Math.PI) / 180);
const at = (xM, yM) => [ORIGIN[0] + xM / (M * cos), ORIGIN[1] + yM / M];
const square = (x, y, side, props = {}) =>
  turf.polygon([[at(x, y), at(x + side, y), at(x + side, y + side), at(x, y + side), at(x, y)]], props);
const line = (pts, props = {}) => turf.lineString(pts.map(([x, y]) => at(x, y)), props);
const near = (actual, expected, tolPct) =>
  assert.ok(Math.abs(actual - expected) <= (expected * tolPct) / 100, `${actual} not within ${tolPct}% of ${expected}`);

test('distance between disjoint squares equals the gap', () => {
  near(distanceM(square(0, 0, 100), square(0, 150, 100)), 50, 0.5);
  near(distanceM(square(0, 0, 100), square(130, 0, 100)), 30, 0.5);
});

test('distance is 0 when geometries touch or overlap', () => {
  assert.equal(distanceM(square(0, 0, 100), square(50, 50, 100)), 0);
});

test('point to polygon distance', () => {
  near(distanceM(turf.point(at(50, 140)), square(0, 0, 100)), 40, 0.5);
});

test('line length inside a polygon', () => {
  const stream = line([[50, -50], [50, 150]]); // crosses a 100 m square top to bottom
  near(lengthInsideM(stream, square(0, 0, 100)), 100, 1);
});

test('half-overlapping squares report half the area', () => {
  const layer = indexLayer({ id: 'h', name: 'Heritage', rule: 'block', features: [square(50, 0, 100, { name: 'Old cemetery' })] });
  const [f] = checkJob(square(0, 0, 100), [layer]);
  assert.equal(f.kind, 'intersects');
  assert.equal(f.rule, 'block');
  assert.equal(f.featureName, 'Old cemetery');
  near(f.overlapM2, 5000, 1);
});

test('setback: within buffer is flagged with distance, outside is not', () => {
  const stream = line([[0, 120], [200, 120]], { name: 'Sample stream' });
  const layer = indexLayer({ id: 'w', name: 'Waterways', rule: 'warn', bufferM: 25, features: [stream] });
  const [f] = checkJob(square(0, 0, 100), [layer]); // 20 m gap
  assert.equal(f.kind, 'setback');
  near(f.distanceM, 20, 1);
  assert.deepEqual(checkJob(square(0, -20, 100), [layer]), []); // 40 m gap
});

test('findings sort block before warn', () => {
  const layers = [
    indexLayer({ id: 'w', name: 'Waterways', rule: 'warn', features: [square(0, 0, 10)] }),
    indexLayer({ id: 'h', name: 'Heritage', rule: 'block', features: [square(0, 0, 10)] }),
  ];
  assert.deepEqual(checkJob(square(0, 0, 100), layers).map((f) => f.rule), ['block', 'warn']);
});

test('clashes need both spatial and temporal overlap', () => {
  const a = { id: 'A', geometry: square(0, 0, 100), start: '2026-12-08', end: '2026-12-10' };
  const b = { id: 'B', geometry: square(50, 50, 100), start: '2026-12-10', end: '2026-12-12' };
  const c = { id: 'C', geometry: square(50, 50, 100), start: '2026-12-11', end: '2026-12-12' };
  const d = { id: 'D', geometry: square(400, 0, 100), start: '2026-12-08', end: '2026-12-10' };
  assert.deepEqual(findClashes([a, b, c, d]).map(({ a, b }) => `${a}-${b}`), ['A-B', 'B-C']);
  assert.deepEqual(findClashes([a, d], { clashM: 350 }).map(({ a, b }) => `${a}-${b}`), ['A-D']);
});

test('an overlap that rounds to 0 m² is described as touching, not as 0 m² inside', () => {
  const f = { kind: 'intersects', featureName: 'Reserve', overlapM2: 0 };
  assert.equal(describe(f), 'Touches the edge of Reserve (overlap under 1 m²)');
  assert.equal(describe({ ...f, overlapM2: 212 }), '212 m² inside Reserve');
});

test('a multi-shape job is checked part by part, and findings say which part', () => {
  const layers = [indexLayer({ id: 'h', name: 'Heritage', rule: 'block', bufferM: 0, features: [square(0, 0, 100, { name: 'Site' })] })];
  const inside = square(50, 0, 100); // half over the site: 5,000 m²
  const away = square(1000, 0, 100);
  const one = checkJobParts(turf.featureCollection([inside]), layers);
  assert.equal(one.length, 1);
  assert.equal(one[0].part, undefined); // a single shape needs no part number
  const two = checkJobParts(turf.featureCollection([away, inside]), layers);
  assert.equal(two.length, 1);
  assert.equal(two[0].part, 2);
  near(two[0].overlapM2, 5000, 0.5);
});
