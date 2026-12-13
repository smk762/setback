// Field photos: geotagged pictures attached to work items and shown as a point layer.
// The picture itself is a Jira attachment on the work item; this module handles the record that places it on the
// map, the EXIF position a phone writes into a JPEG, and the GeoJSON form used for export and the layer.
// Pure functions: no Forge imports, so they run in unit tests and in the browser.

import { FORMER_USER } from './personal-data.js';

export const PHOTO_LAYER_ID = 'field-photos';
export const MAX_PHOTOS = 400; // per project: the index is one stored value
// "Assessment" is the evidence that clears a block from a layer that names it (`clearKind`): fire-damaged trees
// assessed before works. "After works" is the evidence that closes a job (gate.js).
export const PHOTO_KINDS = ['damage', 'hazard', 'assessment', 'before', 'after', 'other'];
export const KIND_LABEL = { damage: 'Damage', hazard: 'Hazard', assessment: 'Assessment', before: 'Before works', after: 'After works', other: 'Other' };

const line = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const round = (n) => Math.round(n * 1e6) / 1e6;

/**
 * Check a photo record from an untrusted caller. `attachmentId`, position and caption are required.
 * Throws an Error with a message fit to show the user.
 */
export function cleanPhoto(input) {
  const attachmentId = String(input?.attachmentId ?? '');
  if (!/^\d{1,18}$/.test(attachmentId)) throw new Error('The photo was not uploaded. Try again.');
  const [lon, lat] = [Number(input?.lon), Number(input?.lat)];
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) throw new Error('Set where the photo was taken: click the map.');
  const caption = line(input?.caption, 140);
  if (caption.length < 3) throw new Error('Say what the photo shows, in at least 3 characters.');
  const takenAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(input?.takenAt)) ? String(input.takenAt).slice(0, 19) : null;
  return {
    attachmentId,
    lon: round(lon),
    lat: round(lat),
    caption,
    kind: PHOTO_KINDS.includes(input?.kind) ? input.kind : 'other',
    takenAt, // from the photo's own EXIF, local time on the camera; null when it had none
    positionFrom: input?.positionFrom === 'photo' ? 'photo' : 'map', // the photo's GPS tag, or placed by hand
    fileName: line(input?.fileName, 120) || 'photo.jpg',
  };
}

/** The account ids of the people who added these photos, without repeats. */
export const adderIds = (photos) => [...new Set((photos ?? []).map((p) => String(p.addedBy?.accountId ?? '')).filter(Boolean))];

/**
 * Photo records with the adder named for display: `addedBy` becomes { accountId, name }. `names` maps account id
 * to the display name Jira gives now; a record saved before names were looked up kept its name as a fallback.
 */
export const withAdderNames = (photos, names) => (photos ?? []).map((p) => {
  if (p.addedBy?.former) return { ...p, addedBy: { former: true, name: FORMER_USER } }; // erased: see personal-data.js
  const accountId = String(p.addedBy?.accountId ?? '');
  if (!accountId) return p;
  return { ...p, addedBy: { accountId, name: names.get(accountId) ?? p.addedBy?.name ?? 'a Jira user' } };
});

/** A photo record as a GeoJSON point. `photo` is the reference the map uses to load the picture. */
export const photoFeature = (p) => ({
  type: 'Feature',
  properties: {
    name: p.caption,
    category: KIND_LABEL[p.kind] ?? p.kind,
    kind: p.kind,
    workItem: p.issueKey,
    takenAt: p.takenAt ?? undefined,
    addedBy: p.addedBy?.name ?? undefined, // set by `withAdderNames` from Jira; only the account id is stored
    addedAt: p.addedAt,
    positionFrom: p.positionFrom === 'photo' ? "the photo's GPS tag" : 'placed on the map',
    fileName: p.fileName,
    photo: `attachment:${p.attachmentId}`,
  },
  geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
});

/** The project's photos as a map layer. Shown for context: jobs are not checked against photos. */
export const photoLayer = (photos) => ({
  id: PHOTO_LAYER_ID,
  name: 'Field photos',
  rule: 'info',
  context: true,
  photos: true,
  bufferM: 0,
  accuracyM: null,
  crs: 'EPSG:7844',
  source: 'Photos attached to work items in this project',
  attribution: 'Field photos: this project',
  style: { color: '#0b5cad', weight: 2, line: 'solid', pattern: 'solid', fillOpacity: 0.9 },
  features: photos.map(photoFeature),
});

/** A value a layer feature may carry in `photo`: a Jira attachment reference, or a small embedded image. */
export const isPhotoRef = (value) =>
  typeof value === 'string' && (/^attachment:\d{1,18}$/.test(value) || (value.length <= 60_000 && /^data:image\/(jpeg|png|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(value)));

// --- EXIF ---------------------------------------------------------------------------------------------
// Just enough of EXIF to read where and when a JPEG was taken: the GPS latitude and longitude and
// DateTimeOriginal. Anything unexpected returns null rather than a wrong position.
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

/** { lon, lat, takenAt } from a JPEG's bytes (ArrayBuffer or Uint8Array); fields are null when absent. */
export function readExif(bytes) {
  const empty = { lon: null, lat: null, takenAt: null };
  try {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (view.getUint16(0) !== 0xffd8) return empty; // not a JPEG
    let at = 2;
    while (at + 4 <= view.byteLength) {
      const marker = view.getUint16(at);
      const size = view.getUint16(at + 2);
      if (marker === 0xffe1 && view.getUint32(at + 4) === 0x45786966) return parseTiff(new DataView(u8.buffer, u8.byteOffset + at + 10, size - 8)) ?? empty;
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break; // start of image data: no EXIF before it
      at += 2 + size;
    }
  } catch { /* malformed: treat as no EXIF */ }
  return empty;
}

function parseTiff(view) {
  const little = view.getUint16(0) === 0x4949;
  if (!little && view.getUint16(0) !== 0x4d4d) return null;
  const u16 = (o) => view.getUint16(o, little);
  const u32 = (o) => view.getUint32(o, little);
  const entries = (offset) => {
    const out = new Map();
    const count = u16(offset);
    for (let i = 0; i < count; i++) {
      const e = offset + 2 + i * 12;
      const [tag, type, n] = [u16(e), u16(e + 2), u32(e + 4)];
      const bytes = (TYPE_SIZE[type] ?? 1) * n;
      out.set(tag, { type, n, at: bytes <= 4 ? e + 8 : u32(e + 8) });
    }
    return out;
  };
  const rationals = ({ n, at }) => Array.from({ length: n }, (_, i) => u32(at + i * 8) / (u32(at + i * 8 + 4) || 1));
  const ascii = ({ n, at }) => Array.from({ length: n }, (_, i) => String.fromCharCode(view.getUint8(at + i))).join('').replace(/\0+$/, '');
  const ifd0 = entries(u32(4));
  const result = { lon: null, lat: null, takenAt: null };
  const exif = ifd0.get(0x8769) && entries(u32(ifd0.get(0x8769).at));
  const when = exif?.get(0x9003) ?? ifd0.get(0x0132); // DateTimeOriginal, else DateTime
  const m = when && ascii(when).match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (m) result.takenAt = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const gps = ifd0.get(0x8825) && entries(u32(ifd0.get(0x8825).at));
  if (gps?.get(2) && gps.get(4)) {
    const degrees = (entry) => { const [d, min = 0, s = 0] = rationals(entry); return d + min / 60 + s / 3600; };
    const lat = degrees(gps.get(2)) * (gps.get(1) && ascii(gps.get(1))[0] === 'S' ? -1 : 1);
    const lon = degrees(gps.get(4)) * (gps.get(3) && ascii(gps.get(3))[0] === 'W' ? -1 : 1);
    // 0,0 is what a camera writes when it has no fix.
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)) {
      result.lat = round(lat);
      result.lon = round(lon);
    }
  }
  return result;
}
