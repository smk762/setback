import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as turf from '@turf/turf';
import { measureCrs } from '../src/geo/crs.js';
import { checkJob, checkJobParts, describe, distanceM, findClashes, indexLayer, lengthInsideM } from '../src/geo/checks.js';

// Shapes are built in MGA2020 zone 55 grid coordinates around a point near Canberra and turned back into
// longitude/latitude, so every expected distance, area and length below is exact by construction, in metres.
const MGA55 = measureCrs(55);
const ORIGIN = [693000, 6093000]; // E, N
const at = (xM, yM) => MGA55.inverse([ORIGIN[0] + xM, ORIGIN[1] + yM]);
const square = (x, y, side, props = {}) =>
  turf.polygon([[at(x, y), at(x + side, y), at(x + side, y + side), at(x, y + side), at(x, y)]], props);
const line = (pts, props = {}) => turf.lineString(pts.map(([x, y]) => at(x, y)), props);
const near = (actual, expected, tolPct) =>
  assert.ok(Math.abs(actual - expected) <= (expected * tolPct) / 100, `${actual} not within ${tolPct}% of ${expected}`);

test('distance between disjoint squares equals the gap', () => {
  near(distanceM(square(0, 0, 100), square(0, 150, 100)), 50, 0.01);
  near(distanceM(square(0, 0, 100), square(130, 0, 100)), 30, 0.01);
});

test('distance is 0 when geometries touch or overlap', () => {
  assert.equal(distanceM(square(0, 0, 100), square(50, 50, 100)), 0);
});

test('point to polygon distance', () => {
  near(distanceM(turf.point(at(50, 140)), square(0, 0, 100)), 40, 0.01);
});

test('line length inside a polygon', () => {
  const stream = line([[50, -50], [50, 150]]); // crosses a 100 m square top to bottom
  near(lengthInsideM(stream, square(0, 0, 100)), 100, 0.01);
});

test('half-overlapping squares report half the area', () => {
  const layer = indexLayer({ id: 'h', name: 'Heritage', rule: 'block', features: [square(50, 0, 100, { name: 'Old cemetery' })] });
  const [f] = checkJob(square(0, 0, 100), [layer]);
  assert.equal(f.kind, 'intersects');
  assert.equal(f.rule, 'block');
  assert.equal(f.featureName, 'Old cemetery');
  near(f.overlapM2, 5000, 0.01);
});

test('setback: within buffer is flagged with distance, outside is not', () => {
  const stream = line([[0, 120], [200, 120]], { name: 'Sample stream' });
  const layer = indexLayer({ id: 'w', name: 'Waterways', rule: 'warn', bufferM: 25, features: [stream] });
  const [f] = checkJob(square(0, 0, 100), [layer]); // 20 m gap
  assert.equal(f.kind, 'setback');
  near(f.distanceM, 20, 0.01);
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

test('a line feature through a job area: the length is of the feature, inside the job area', () => {
  // A 100 m square job; the track runs x=50 from y=-50 to y=150, so 100 m of it lies inside.
  const layer = indexLayer({ id: 't', name: 'Tracks', rule: 'warn', features: [line([[50, -50], [50, 150]], { name: 'Ridge track' })] });
  const [f] = checkJob(square(0, 0, 100), [layer]);
  assert.equal(f.lengthInsideM, 100);
  assert.equal(f.lengthOf, undefined);
  assert.equal(describe(f), '100 m of Ridge track inside the job area');
});

test('a line job through an area: the length is of the job, inside the feature', () => {
  // The job runs y=50 from x=-68 to x=232 (300 m); the cordon is 168 m wide (x=0..168), so 168 m of the job is inside.
  const layer = indexLayer({ id: 'c', name: 'Hotspot cordon', rule: 'block', features: [turf.polygon([[at(0, 0), at(168, 0), at(168, 100), at(0, 100), at(0, 0)]], { name: 'Hotspot cordon 2' })] });
  const [f] = checkJob(line([[-68, 50], [232, 50]]), [layer]);
  assert.equal(f.kind, 'intersects');
  assert.equal(f.lengthInsideM, 168);
  assert.equal(f.lengthOf, 'job');
  assert.equal(describe(f), '168 m of the job inside Hotspot cordon 2');
  assert.equal(describe({ ...f, lengthInsideM: 1155 }), '1,155 m of the job inside Hotspot cordon 2');
});

test('a length inside that rounds to 0 m is described as touching, not as 0 m', () => {
  // The job ends 0.3 m inside the cordon's west edge: rounds to 0 m.
  const layer = indexLayer({ id: 'c', name: 'Hotspot cordon', rule: 'block', features: [square(0, 0, 100, { name: 'Hotspot cordon 2' })] });
  const [f] = checkJob(line([[-50, 50], [0.3, 50]]), [layer]);
  assert.equal(f.lengthInsideM, 0);
  assert.equal(describe(f), 'Touches the edge of Hotspot cordon 2 (under 1 m inside)');
  assert.equal(describe({ kind: 'intersects', featureName: 'Ridge track', lengthInsideM: 0 }), 'Touches the edge of Ridge track (under 1 m inside)');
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
  near(two[0].overlapM2, 5000, 0.01);
});
