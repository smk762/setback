import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as turf from '@turf/turf';
import { measureCrs, measureCrsForBbox, reproject, zoneForLongitude } from '../src/geo/crs.js';
import * as planar from '../src/geo/planar.js';
import { checkJob, distanceM, indexLayer, measureCrsOf } from '../src/geo/checks.js';

const dms = (d, m, s) => d + m / 60 + s / 3600;
const close = (actual, expected, tol) => assert.ok(Math.abs(actual - expected) <= tol, `${actual} not within ${tol} of ${expected}`);

// An independent transverse Mercator (Krüger n-series to n⁴ on GRS80), written out here so the projection
// library is checked against something other than itself.
function kruger(lon, lat, zone) {
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9996;
  const n = f / (2 - f);
  const A = (a / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64 + n ** 6 / 256);
  const alpha = [
    n / 2 - (2 / 3) * n ** 2 + (5 / 16) * n ** 3 + (41 / 180) * n ** 4,
    (13 / 48) * n ** 2 - (3 / 5) * n ** 3 + (557 / 1440) * n ** 4,
    (61 / 240) * n ** 3 - (103 / 140) * n ** 4,
    (49561 / 161280) * n ** 4,
  ];
  const e = Math.sqrt(f * (2 - f));
  const phi = (lat * Math.PI) / 180;
  const lam = ((lon - ((zone - 1) * 6 - 177)) * Math.PI) / 180;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lam));
  const eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let x = xi, y = eta;
  alpha.forEach((c, i) => {
    x += c * Math.sin(2 * (i + 1) * xi) * Math.cosh(2 * (i + 1) * eta);
    y += c * Math.cos(2 * (i + 1) * xi) * Math.sinh(2 * (i + 1) * eta);
  });
  return [500000 + k0 * A * y, 10000000 + k0 * A * x];
}

test('zones: 6° wide, MGA2020 codes for Australian zones only', () => {
  assert.equal(zoneForLongitude(149.13), 55); // Canberra
  assert.equal(zoneForLongitude(149.999), 55);
  assert.equal(zoneForLongitude(150), 56);
  assert.equal(zoneForLongitude(144), 55);
  assert.equal(zoneForLongitude(143.999), 54);
  assert.deepEqual([measureCrs(55).code, measureCrs(55).name], ['EPSG:7855', 'MGA2020 zone 55']);
  assert.deepEqual([measureCrs(46).code, measureCrs(59).code], ['EPSG:7846', 'EPSG:7859']);
  assert.equal(measureCrs(60).code, null); // east of 156°E is not an MGA zone
  assert.equal(measureCrsForBbox([149.1, -35.3, 149.2, -35.2]).zone, 55);
});

test('projection matches the published ICSM test point (Flinders Peak, zone 55) to 1 mm', () => {
  // GDA technical manual: 37°57'03.7203"S 144°25'29.5244"E → E 273 741.297, N 5 796 489.777.
  const [e, n] = measureCrs(55).forward([dms(144, 25, 29.5244), -dms(37, 57, 3.7203)]);
  close(e, 273741.297, 0.001);
  close(n, 5796489.777, 0.001);
});

test('projection matches an independent Krüger-series implementation to 0.1 mm across the ACT', () => {
  for (const [lon, lat] of [[149.13, -35.28], [148.76, -35.92], [149.4, -35.12], [149.999, -35.5]]) {
    const [e, n] = measureCrs(55).forward([lon, lat]);
    const [ke, kn] = kruger(lon, lat, 55);
    close(e, ke, 0.0001);
    close(n, kn, 0.0001);
  }
});

test('forward then inverse returns the same position to 1e-9 degrees', () => {
  const crs = measureCrs(55);
  const [lon, lat] = crs.inverse(crs.forward([149.1734, -35.2512]));
  close(lon, 149.1734, 1e-9);
  close(lat, -35.2512, 1e-9);
});

test('a 100 m grid square measures 10 000 m², and a 20 m hole takes 400 m² off', () => {
  const crs = measureCrs(55);
  const ring = (x, y, side) => [[x, y], [x + side, y], [x + side, y + side], [x, y + side], [x, y]].map(([e, n]) => crs.inverse([693000 + e, 6093000 + n]));
  const square = reproject(turf.polygon([ring(0, 0, 100)]), crs.forward);
  close(planar.area(square.geometry), 10000, 10); // ±0.1%
  close(planar.area(square.geometry), 10000, 0.001); // and in fact to the square millimetre
  const holed = reproject(turf.polygon([ring(0, 0, 100), ring(40, 40, 20)]), crs.forward);
  close(planar.area(holed.geometry), 9600, 0.001);
});

test('plane geometry: point to segment, and a line crossing a holed polygon', () => {
  assert.equal(planar.pointToSegment([5, 3], [0, 0], [10, 0]), 3);
  assert.equal(planar.pointToSegment([13, 4], [0, 0], [10, 0]), 5); // beyond the end: 3-4-5 to the end point
  const holed = turf.polygon([
    [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]],
    [[40, 40], [60, 40], [60, 60], [40, 60], [40, 40]],
  ]);
  // Enters at x=0, leaves at x=100, with 20 m of the 100 m inside the hole.
  assert.equal(planar.lengthInside(turf.lineString([[-50, 50], [150, 50]]).geometry, holed), 80);
  assert.equal(planar.lengthInside(turf.lineString([[-50, 10], [150, 10]]).geometry, holed), 100);
  assert.equal(planar.lengthInside(turf.lineString([[-50, 150], [150, 150]]).geometry, holed), 0);
});

test('grid distance is not Web Mercator distance: a 1 000 m gap near Canberra stays 1 000 m', () => {
  const crs = measureCrs(55);
  const a = turf.point(crs.inverse([693000, 6093000]));
  const b = turf.point(crs.inverse([694000, 6093000]));
  close(distanceM(a, b), 1000, 0.001);
  const [ax] = turf.toMercator(a).geometry.coordinates;
  const [bx] = turf.toMercator(b).geometry.coordinates;
  assert.ok(Math.abs(bx - ax) > 1200, 'Web Mercator stretches the same gap past 1 200 m at 35°S');
});

test('a job straddling 150°E is measured in the zone under its centre, and both zones agree to 0.1%', () => {
  const z55 = measureCrs(55);
  const [e150] = z55.forward([150, -35.5]);
  const west = turf.point(z55.inverse([e150 - 400, 6069000]));
  const east = turf.point(z55.inverse([e150 + 600, 6069000]));
  assert.ok(west.geometry.coordinates[0] < 150 && east.geometry.coordinates[0] > 150);
  const job = turf.lineString([west.geometry.coordinates, east.geometry.coordinates]);
  assert.equal(measureCrsOf(job).code, 'EPSG:7856'); // the centre is 100 m east of the boundary
  close(distanceM(west, east, measureCrs(55)), 1000, 0.001);
  close(distanceM(west, east, measureCrs(56)), 1000, 1); // ±0.1%
});

test('checkJob measures a setback on the grid: 9.6 m is inside a 10 m setback, 10.4 m is not', () => {
  const crs = measureCrs(55);
  const sq = (x, y, side) => turf.polygon([[[x, y], [x + side, y], [x + side, y + side], [x, y + side], [x, y]].map(([e, n]) => crs.inverse([693000 + e, 6093000 + n]))]);
  const layer = indexLayer({ id: 'h', name: 'Heritage', rule: 'block', bufferM: 10, features: [sq(0, 0, 50)] });
  const [inside] = checkJob(sq(59.6, 0, 50), [layer]);
  assert.deepEqual([inside.kind, inside.distanceM, inside.bufferM], ['setback', 9.6, 10]);
  assert.deepEqual(checkJob(sq(60.4, 0, 50), [layer]), []);
});
