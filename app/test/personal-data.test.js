import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMER_USER, accountsOf, forgetInJob, forgetInPhotos } from '../src/geo/personal-data.js';
import { withNames, signerIds, carryClearances } from '../src/geo/clearance.js';
import { photoFeature, withAdderNames, adderIds } from '../src/geo/photos.js';
import { jobProperty } from '../src/geo/job-record.js';

const NOW = '2026-12-12T00:00:00.000Z';
const block = (by, at) => ({ layerId: 'ex-hazard-trees', layerName: 'Exercise fire-damaged trees', featureName: 'Zone A', rule: 'block', lengthInsideM: 1155, cleared: { by, at, evidence: { attachmentId: '10042', caption: 'Trees assessed' } } });
const entries = [
  { key: 'job:101', value: { findings: [block({ accountId: 'a1' }, '2026-12-03T02:00:00.000Z'), { layerId: 'x', rule: 'warn' }] } },
  { key: 'job:102', value: { findings: [block({ accountId: 'a1' }, '2026-12-05T02:00:00.000Z'), block({ accountId: 'unknown' }, 'x')] } },
  { key: 'photos:200', value: { items: [{ attachmentId: '1', addedBy: { accountId: 'a2' }, addedAt: '2026-12-04T01:00:00Z' }, { attachmentId: '2', addedBy: null }, { attachmentId: '3', addedBy: { accountId: 'a3' } }] } },
  { key: 'styles', value: { addedBy: { accountId: 'not-a-record' } } },
];

test('each stored account id is reported once, with the time of its latest record', () => {
  assert.deepEqual(accountsOf(entries, NOW), [
    { accountId: 'a1', updatedAt: '2026-12-05T02:00:00.000Z' },
    { accountId: 'a2', updatedAt: '2026-12-04T01:00:00.000Z' },
    { accountId: 'a3', updatedAt: NOW }, // a record with no time is reported as of now
  ]);
  assert.deepEqual(accountsOf([], NOW), []);
});

test('a closed account is erased from clearances and photos; the records stay', () => {
  const closed = new Set(['a1', 'a2']);
  const job = forgetInJob(entries[0].value, closed);
  assert.deepEqual(job.findings[0].cleared.by, { former: true });
  assert.equal(job.findings[0].cleared.evidence.attachmentId, '10042');
  assert.equal(job.findings[1], entries[0].value.findings[1]);
  assert.ok(!JSON.stringify(job).includes('a1'));
  const photos = forgetInPhotos(entries[2].value, closed);
  assert.deepEqual(photos.items.map((p) => p.addedBy), [{ former: true }, null, { accountId: 'a3' }]);
  // Nothing to erase: null, so nothing is written.
  assert.equal(forgetInJob(entries[0].value, new Set(['zz'])), null);
  assert.equal(forgetInPhotos(entries[2].value, new Set()), null);
});

test('an erased account shows as "a former user" in the app, the property and the photo layer', () => {
  const job = forgetInJob(entries[0].value, new Set(['a1']));
  assert.equal(withNames(job.findings, new Map([['a1', 'Should not show']]))[0].cleared.by.name, FORMER_USER);
  assert.deepEqual(signerIds(job.findings), []);
  const p = jobProperty({ geometry: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [149.17, -35.25] } }] }, findings: job.findings, savedAt: NOW });
  assert.deepEqual(p.findings[0].cleared.former, true);
  assert.equal(p.findings[0].cleared.accountId, undefined);
  assert.equal(withNames(p.findings, new Map())[0].cleared.by.name, FORMER_USER);
  // A re-check keeps the clearance erased.
  assert.deepEqual(carryClearances(job.findings, [job.findings[0]]).findings[0].cleared.by, { former: true });
  const photos = forgetInPhotos(entries[2].value, new Set(['a2'])).items;
  assert.deepEqual(adderIds(photos), ['a3']);
  const named = withAdderNames(photos, new Map([['a3', 'Crew Three']]));
  assert.equal(photoFeature({ ...named[0], lon: 149.17, lat: -35.25 }).properties.addedBy, FORMER_USER);
  assert.equal(named[2].addedBy.name, 'Crew Three');
});
