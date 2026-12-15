import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHOTO_LAYER_ID, adderIds, cleanPhoto, isPhotoRef, photoFeature, photoLayer, readExif, withAdderNames } from '../src/geo/photos.js';
import { cleanFeatures } from '../src/geo/site-layers.js';
import { geotagJpeg, jpegWithExif } from '../tools/exif-segment.mjs';

test('readExif reads the position and time a phone writes into a JPEG', () => {
  // 35 + 15/60 + 30/3600 = 35.258333; 149 + 10/60 + 12/3600 = 149.17
  assert.deepEqual(readExif(jpegWithExif()), { lon: 149.17, lat: -35.258333, takenAt: '2026-12-02T09:41:07' });
  assert.deepEqual(readExif(jpegWithExif({ little: false })), { lon: 149.17, lat: -35.258333, takenAt: '2026-12-02T09:41:07' });
  assert.equal(readExif(jpegWithExif({ latRef: 'N', lonRef: 'W' })).lon, -149.17);
  assert.equal(readExif(jpegWithExif({ latRef: 'N', lonRef: 'W' })).lat, 35.258333);
});

test('readExif gives no position for a photo without one, a 0,0 fix, or a file that is not a JPEG', () => {
  assert.deepEqual(readExif(jpegWithExif({ gps: false })), { lon: null, lat: null, takenAt: '2026-12-02T09:41:07' });
  assert.equal(readExif(jpegWithExif({ lat: [0, 0, 0], lon: [0, 0, 0] })).lat, null);
  assert.deepEqual(readExif(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), { lon: null, lat: null, takenAt: null });
  assert.deepEqual(readExif(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff])), { lon: null, lat: null, takenAt: null });
  assert.deepEqual(readExif(new ArrayBuffer(0)), { lon: null, lat: null, takenAt: null });
});

test('geotagJpeg writes a decimal position that readExif gets back to within 0.3 m', () => {
  const tagged = geotagJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0, 2, 0xff, 0xda, 0, 2]), { lon: 149.17587, lat: -35.25507, taken: '2026:12:02 10:15:00' });
  const read = readExif(tagged);
  assert.ok(Math.abs(read.lon - 149.17587) < 3e-6 && Math.abs(read.lat - -35.25507) < 3e-6, JSON.stringify(read));
  assert.equal(read.takenAt, '2026-12-02T10:15:00');
  assert.deepEqual([...tagged.slice(0, 4)], [0xff, 0xd8, 0xff, 0xe1]);
});

test('cleanPhoto requires an upload, a position and a caption, and normalises the rest', () => {
  const good = { attachmentId: '10042', lon: 149.1700004, lat: -35.2583331, caption: '  Burnt   guardrail at the bend ', kind: 'damage', takenAt: '2026-12-02T09:41:07', positionFrom: 'photo', fileName: 'IMG_1.jpg' };
  assert.deepEqual(cleanPhoto(good), { attachmentId: '10042', lon: 149.17, lat: -35.258333, caption: 'Burnt guardrail at the bend', kind: 'damage', takenAt: '2026-12-02T09:41:07', positionFrom: 'photo', fileName: 'IMG_1.jpg' });
  assert.equal(cleanPhoto({ ...good, kind: 'selfie', takenAt: 'yesterday', positionFrom: 'guess' }).kind, 'other');
  assert.equal(cleanPhoto({ ...good, takenAt: 'yesterday' }).takenAt, null);
  assert.equal(cleanPhoto({ ...good, positionFrom: 'guess' }).positionFrom, 'map');
  assert.throws(() => cleanPhoto({ ...good, attachmentId: '../1' }), /not uploaded/);
  assert.throws(() => cleanPhoto({ ...good, lat: null, lon: undefined }), /click the map/);
  assert.throws(() => cleanPhoto({ ...good, lat: 95 }), /click the map/);
  assert.throws(() => cleanPhoto({ ...good, caption: 'x' }), /at least 3/);
});

test('a photo becomes a point feature that names its work item and its picture', () => {
  const record = { attachmentId: '10042', lon: 149.17, lat: -35.258333, caption: 'Burnt guardrail', kind: 'damage', takenAt: null, positionFrom: 'map', fileName: 'a.jpg', issueKey: 'WORKS-6', addedBy: { accountId: 'abc' }, addedAt: '2026-12-02T01:00:00.000Z' };
  assert.equal(photoFeature(record).properties.addedBy, undefined); // nothing stored to show until Jira is asked
  assert.deepEqual(adderIds([record, record, { ...record, addedBy: null }]), ['abc']);
  const f = photoFeature(withAdderNames([record], new Map([['abc', 'Crew Two']]))[0]);
  assert.deepEqual(f.geometry, { type: 'Point', coordinates: [149.17, -35.258333] });
  assert.equal(f.properties.photo, 'attachment:10042');
  assert.equal(f.properties.workItem, 'WORKS-6');
  assert.equal(f.properties.addedBy, 'Crew Two'); // the name only, as Jira gives it now; the account id stays on the server
  assert.equal(withAdderNames([{ ...record, addedBy: { accountId: 'abc', name: 'Old' } }], new Map())[0].addedBy.name, 'Old');
  assert.equal(withAdderNames([record], new Map())[0].addedBy.name, 'a Jira user');
  assert.equal(f.properties.category, 'Damage');
  const layer = photoLayer([record]);
  assert.equal(layer.id, PHOTO_LAYER_ID);
  assert.equal(layer.context, true); // shown, never checked against
});

test('photo references: attachments and small embedded images only', () => {
  assert.ok(isPhotoRef('attachment:10042'));
  assert.ok(isPhotoRef('data:image/png;base64,iVBORw0KGgo='));
  assert.ok(isPhotoRef('data:image/svg+xml;base64,PHN2Zz4='));
  assert.ok(!isPhotoRef('https://example.com/a.jpg')); // the page cannot load outside images
  assert.ok(!isPhotoRef('javascript:alert(1)'));
  assert.ok(!isPhotoRef('data:text/html;base64,PGI+'));
  assert.ok(!isPhotoRef(`data:image/png;base64,${'A'.repeat(70_000)}`));
});

test('an uploaded layer keeps a valid photo reference whole and drops any other long value', () => {
  const photo = `data:image/png;base64,${'A'.repeat(5000)}`;
  const point = (props) => ({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: [149.17, -35.25] } });
  assert.equal(cleanFeatures([point({ name: 'A', photo })])[0].properties.photo, photo);
  assert.equal(cleanFeatures([point({ name: 'A', photo: 'attachment:7' })])[0].properties.photo, 'attachment:7');
  assert.equal(cleanFeatures([point({ name: 'A', photo: 'https://example.com/a.jpg' })])[0].properties.photo, undefined);
  assert.equal(cleanFeatures([point({ name: 'A', notes: 'n'.repeat(5000) })])[0].properties.notes.length, 200);
});
