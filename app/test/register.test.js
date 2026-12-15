import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dueDate, impliedSequence, mapColumns, matchAssets, parseCsv, priorityBucket, readRegister, riskRating, weatherTriggers } from '../src/import/register.js';
import { assetIndex } from '../src/geo/layers/exercise-assets.js';

const csv = readFileSync(new URL('./fixtures/register-27.csv', import.meta.url), 'utf8');

test('parseCsv handles quotes, doubled quotes, embedded commas and newlines, CRLF and a BOM', () => {
  const rows = parseCsv('﻿a,b,c\r\n1,"two, 2","say ""hi"""\r\n"line\nbreak",,x\r\n\r\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1', 'two, 2', 'say "hi"'], ['line\nbreak', '', 'x']]);
});

test('mapColumns accepts the published column names in any order or case, and reports what is missing', () => {
  const { index, missing } = mapColumns(['Proposed Risk Treatment', 'RISK', 'Value / Asset', 'Residual risk', 'Theme']);
  assert.deepEqual([index.treatment, index.risk, index.asset, index.residualRisk, index.theme], [0, 1, 2, 3, 4]);
  assert.deepEqual(missing, []);
  assert.deepEqual(mapColumns(['Theme', 'Threat']).missing, ['asset', 'risk', 'treatment']);
});

test('risk ratings and priority buckets are read from their usual wordings', () => {
  assert.deepEqual(['Extreme', 'high', ' Medium ', 'LOW', 'Severe'].map(riskRating), ['Extreme', 'High', 'Medium', 'Low', null]);
  assert.equal(priorityBucket('High priority – undertake as soon as possible'), 'asap');
  assert.equal(priorityBucket('Within 3 months'), '3m');
  assert.equal(priorityBucket('within twelve months'), '12m');
  assert.equal(priorityBucket('When funded'), null);
});

test('due dates count from the assessment date; month ends are clamped', () => {
  assert.equal(dueDate('asap', '2026-12-04'), '2026-12-18'); // 14 days by default
  assert.equal(dueDate('asap', '2026-12-04', { asapDays: 7 }), '2026-12-11');
  assert.equal(dueDate('3m', '2026-12-04'), '2027-03-04');
  assert.equal(dueDate('12m', '2026-12-04'), '2027-12-04');
  assert.equal(dueDate('3m', '2026-11-30'), '2027-02-28'); // not 2 March
  assert.equal(dueDate('12m', '2028-02-29'), '2029-02-28'); // leap day
  assert.equal(dueDate(null, '2026-12-04'), null);
  assert.throws(() => dueDate('3m', 'next week'), /not a date/);
});

test('weather triggers and implied sequencing are read from the wording', () => {
  assert.deepEqual(weatherTriggers('Significant rain'), ['rain']);
  assert.deepEqual(weatherTriggers('A hot, dry, windy day'), ['wind', 'heat']);
  assert.deepEqual(weatherTriggers('Public re-entry'), []);
  assert.deepEqual(impliedSequence('Rehabilitate the dozer line. Only after heritage inspection (R07).'), { after: ['R07'], before: [] });
  assert.deepEqual(impliedSequence('An ecologist marks habitat trees before hazard tree works (R01).'), { after: [], before: ['R01'] });
  assert.deepEqual(impliedSequence('See also R05.'), { after: [], before: [] }); // a bare mention implies no order
});

test('matchAssets proposes by name: exact, likely (reworded) and none', () => {
  assert.deepEqual(matchAssets('Saddle Fire Trail', assetIndex)[0], { assetId: 'saddle-fire-trail', name: 'Saddle Fire Trail', score: 1, confidence: 'exact' });
  assert.deepEqual(matchAssets('saddle fire trails', assetIndex)[0].confidence, 'exact'); // case and plural
  const reworded = matchAssets('Boundary fence, eastern side', assetIndex);
  assert.deepEqual([reworded[0].assetId, reworded[0].confidence], ['eastern-boundary-fence', 'likely']);
  assert.equal(reworded[1].assetId, 'western-boundary-fence'); // two of three words: offered second, as possible
  assert.equal(reworded[1].confidence, 'possible');
  assert.deepEqual(matchAssets('Historic survey marker on the summit', assetIndex).map((c) => [c.assetId, c.confidence]), [['summit-road', 'possible'], ['summit-toilets', 'possible']]); // only "summit": weak suggestions, never placed by default
  assert.deepEqual(matchAssets('Threatened grassland on the eastern footslope', assetIndex), []);
});

test('the exercise register reads as 27 treatments: 9 extreme, 14 high, 4 medium', () => {
  const { items, problems } = readRegister(csv, { assessmentDate: '2026-12-04', assets: assetIndex });
  assert.deepEqual(problems, []);
  assert.equal(items.length, 27);
  const count = (risk) => items.filter((i) => i.risk === risk).length;
  assert.deepEqual([count('Extreme'), count('High'), count('Medium'), count('Low')], [9, 14, 4, 0]);
  assert.deepEqual(items.map((i) => i.ref), Array.from({ length: 27 }, (_, n) => `R${String(n + 1).padStart(2, '0')}`));
  const buckets = (b) => items.filter((i) => i.bucket === b).length;
  assert.deepEqual([buckets('asap'), buckets('3m'), buckets('12m'), buckets(null)], [9, 12, 6, 0]);
  assert.ok(items.every((i) => i.dueDate && i.summary.length <= 200));
});

test('the exercise register: due dates, weather, sequencing and matches on known rows', () => {
  const { items } = readRegister(csv, { assessmentDate: '2026-12-04', assets: assetIndex });
  const by = Object.fromEntries(items.map((i) => [i.ref, i]));
  assert.deepEqual([by.R01.dueDate, by.R05.dueDate, by.R13.dueDate], ['2026-12-18', '2027-03-04', '2027-12-04']);
  assert.deepEqual(by.R08.weather, ['rain']);
  assert.deepEqual(by.R25.weather, ['wind', 'heat']);
  // Dozer-line rehabilitation waits for the heritage inspection; hazard tree works wait for the ecologist.
  assert.deepEqual(by.R08.waitsFor, ['R07']);
  assert.deepEqual(by.R10.waitsFor, ['R09']);
  assert.deepEqual(by.R01.waitsFor, ['R21']);
  assert.deepEqual(by.R23.waitsFor, ['R02']);
  assert.equal(items.filter((i) => i.waitsFor.length).length, 4);
  assert.equal(by.R08.candidates[0].assetId, 'northern-containment-line');
  assert.equal(by.R07.candidates[0].assetId, 'northern-containment-line');
  assert.equal(by.R22.candidates[0].assetId, 'quarry-dam');
  // Rows a planner must place by hand: nothing on the map matches by name.
  assert.deepEqual(items.filter((i) => !i.candidates.length).map((i) => i.ref), ['R20', 'R26']);
});

test('a register with missing columns is refused with the column names; row doubts are warnings', () => {
  assert.deepEqual(readRegister('Theme,Threat\nFlora,Weeds', { assessmentDate: '2026-12-04' }).problems, ['Missing columns: Value/Asset, Risk, Proposed Risk Treatment.']);
  const { items } = readRegister('Value/Asset,Risk,Proposed Risk Treatment\nOld hut,Severe,Fix it when funded', { assessmentDate: '2026-12-04' });
  assert.equal(items[0].ref, 'R01');
  assert.equal(items[0].dueDate, null);
  assert.equal(items[0].warnings.length, 3); // no priority, unknown risk, no asset match
});

test('the demo register bundled with the app reads as 13 treatments, 11 placed by name, with one link', () => {
  const demo = readFileSync(new URL('../demo/exercise-register.csv', import.meta.url), 'utf8');
  const { items, problems } = readRegister(demo, { assessmentDate: '2026-12-04', assets: assetIndex });
  assert.deepEqual(problems, []);
  assert.deepEqual(items.map((i) => i.ref), Array.from({ length: 13 }, (_, n) => `R${String(n + 1).padStart(2, '0')}`));
  assert.deepEqual([items.filter((i) => i.risk === 'Extreme').length, items.filter((i) => i.risk === 'High').length], [8, 5]);
  assert.deepEqual(items.filter((i) => i.waitsFor.length).map((i) => [i.ref, i.waitsFor]), [['R07', ['R06']]]); // the dozer line waits for its heritage inspection
  assert.deepEqual(items.filter((i) => !i.candidates.some((c) => c.confidence !== 'possible')).map((i) => i.ref), ['R11', 'R13']); // left to place by hand
});

test('a register with two rows of one ref is refused, so their locations and links cannot be mixed up', () => {
  const csv = 'Ref,Value/Asset,Risk,Proposed Risk Treatment\nR01,Gate,High,Fix as soon as possible\nR01,Sign,Low,Replace within 3 months\n';
  const { items, problems } = readRegister(csv, { assessmentDate: '2026-12-01' });
  assert.equal(items.length, 0);
  assert.match(problems[0], /R01/);
});
