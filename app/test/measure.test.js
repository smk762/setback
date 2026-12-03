import test from 'node:test';
import assert from 'node:assert/strict';
import { measureCrs } from '../src/geo/crs.js';
import { measureShape, measureText } from '../src/geo/measure.js';

// Shapes are laid out in metres on MGA2020 zone 55 (the demo area), then stored as longitude/latitude.
const grid = measureCrs(55);
const at = (e, n) => grid.inverse([694_000 + e, 6_095_000 + n]);
const feature = (type, coordinates) => ({ type: 'Feature', properties: {}, geometry: { type, coordinates } });
const near = (got, want, tol = 0.01) => assert.ok(Math.abs(got - want) < tol, `${got} is not ${want}`);

test('a line is measured along its segments: 300 m east then 400 m north is 700 m', () => {
  const m = measureShape(feature('LineString', [at(0, 0), at(300, 0), at(300, 400)]));
  assert.equal(m.kind, 'line');
  near(m.lengthM, 700);
  assert.equal(m.crs.name, 'MGA2020 zone 55');
  assert.equal(measureText(m), '700 m');
});

test('a 3-4-5 diagonal is 500 m', () => {
  near(measureShape(feature('LineString', [at(0, 0), at(300, 400)])).lengthM, 500);
});

test('a 300 m by 400 m rectangle is 120,000 m² (12 ha) with a 1,400 m perimeter', () => {
  const m = measureShape(feature('Polygon', [[at(0, 0), at(300, 0), at(300, 400), at(0, 400), at(0, 0)]]));
  assert.equal(m.kind, 'area');
  near(m.areaM2, 120_000, 0.5);
  near(m.perimeterM, 1400);
  assert.equal(measureText(m), '12 ha · perimeter 1,400 m');
});

test('a small area is given in square metres, a long line in kilometres', () => {
  const small = measureShape(feature('Polygon', [[at(0, 0), at(30, 0), at(30, 40), at(0, 0)]]));
  near(small.areaM2, 600, 0.01);
  assert.equal(measureText(small), '600 m² · perimeter 120 m');
  assert.equal(measureText(measureShape(feature('LineString', [at(0, 0), at(12_340, 0)]))), '12.34 km');
});

test('points and other shapes are not measured', () => {
  assert.equal(measureShape(feature('Point', at(0, 0))), null);
  assert.equal(measureText(null), '');
});
