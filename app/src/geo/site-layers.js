// Layers an administrator adds to a site: uploaded as GeoJSON, or fetched from the catalogue.
// Pure functions: validation of what an untrusted caller sends, and the split into storage-sized pieces.
import * as turf from '@turf/turf';
import { LINES, PATTERNS } from './layers/styles.js';
import { isPhotoRef } from './photos.js';

export const MAX_SITE_LAYERS = 20;
export const MAX_FEATURES = 2000;
export const MAX_LAYER_BYTES = 2_000_000;
export const CHUNK_BYTES = 180_000; // one stored piece; app storage holds about 240 kB per value
const MAX_PROPS = 8;
const GEOMETRY_TYPES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']);
const NAME_KEYS = ['name', 'Name', 'NAME', 'title', 'Title', 'label', 'Label', 'id', 'ID'];

const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
const line = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Starting styles for added layers, in turn. An administrator can change them in Layer styles.
const PALETTE = [
  { color: '#0f766e', line: 'solid', pattern: 'diagonal' },
  { color: '#7e22ce', line: 'solid', pattern: 'horizontal' },
  { color: '#be185d', line: 'dashed', pattern: 'cross' },
  { color: '#1e40af', line: 'solid', pattern: 'backdiagonal' },
  { color: '#854d0e', line: 'dashdot', pattern: 'vertical' },
  { color: '#334155', line: 'dotted', pattern: 'dots' },
];
export const paletteStyle = (n) => ({ weight: 2, ...PALETTE[n % PALETTE.length] });

/**
 * Check the description of a layer being added. Returns the fields that are stored; throws an Error with a
 * message fit to show the user.
 */
export function cleanLayerMeta(input) {
  const name = line(input?.name, 80);
  if (name.length < 3) throw new Error('Give the layer a name of at least 3 characters.');
  if (!['block', 'warn', 'info'].includes(input?.rule)) throw new Error('Choose what the layer does: block, warn or note.');
  const bufferM = Number(input?.bufferM ?? 0);
  if (!Number.isFinite(bufferM) || bufferM < 0 || bufferM > 1000) throw new Error('The setback must be from 0 to 1000 metres.');
  const source = line(input?.source, 200);
  const attribution = line(input?.attribution, 200);
  if (!source || !attribution) throw new Error('Say where the data comes from and how it must be credited.');
  if (input?.licenceConfirmed !== true) throw new Error('Confirm that the licence of this data allows it to be used here.');
  const style = input?.style;
  const styleOk = style && /^#[0-9a-f]{6}$/i.test(style.color) && LINES.includes(style.line) && PATTERNS.includes(style.pattern);
  return {
    name,
    rule: input.rule,
    bufferM: Math.round(bufferM),
    context: input?.context === true, // drawn, not checked
    restricted: input?.restricted === true, // checked on the server, never sent to a browser
    source,
    attribution,
    ...(styleOk ? { style: { color: style.color.toLowerCase(), weight: Math.min(6, Math.max(0.5, Number(style.weight) || 2)), line: style.line, pattern: style.pattern } } : {}),
  };
}

/** A layer id that is not in use: "site-" plus the name in lower-case letters, digits and hyphens. */
export function layerId(name, taken) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'layer';
  for (let n = 1; ; n++) {
    const id = `site-${slug}${n > 1 ? `-${n}` : ''}`;
    if (!taken.includes(id)) return id;
  }
}

/**
 * Check GeoJSON features from an untrusted caller. Returns clean features with coordinates rounded to 6 decimals
 * (about 0.1 m), a `name`, and up to 8 simple attributes. Features without a geometry are dropped.
 */
export function cleanFeatures(features, { nameField, numberFrom = 0 } = {}) {
  if (!Array.isArray(features)) throw new Error('The file must be a GeoJSON FeatureCollection.');
  const out = [];
  for (const input of features) {
    const geometry = input?.type === 'Feature' ? input.geometry : input;
    if (!geometry) continue;
    if (!GEOMETRY_TYPES.has(geometry.type) || !Array.isArray(geometry.coordinates)) throw new Error(`Feature ${numberFrom + out.length + 1} is not a point, line or polygon.`);
    let coords;
    try { coords = turf.coordAll(geometry); } catch { throw new Error(`Feature ${numberFrom + out.length + 1} has malformed coordinates.`); }
    if (!coords.length) continue;
    for (const [lon, lat] of coords) {
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) {
        throw new Error('The coordinates are not longitude and latitude. Export the layer as GeoJSON in GDA2020 or WGS 84 (EPSG:7844 or EPSG:4326) and try again.');
      }
    }
    const given = input?.properties && typeof input.properties === 'object' ? input.properties : {};
    const nameKey = nameField && given[nameField] != null ? nameField : NAME_KEYS.find((k) => given[k] != null && given[k] !== '');
    const properties = { name: nameKey ? line(given[nameKey], 120) : `Feature ${numberFrom + out.length + 1}` }; // numbered across the pieces of an upload
    for (const [key, value] of Object.entries(given)) {
      if (Object.keys(properties).length > MAX_PROPS) break;
      if (key === nameKey || key === 'name' || !/^[\w .-]{1,40}$/.test(key)) continue;
      // `photo` is the one long value allowed: a Jira attachment reference or a small embedded image.
      if (key === 'photo') { if (isPhotoRef(value)) properties.photo = value; continue; }
      if (typeof value === 'number' || typeof value === 'boolean') properties[key] = value;
      else if (typeof value === 'string' && value) properties[key] = line(value, 200);
    }
    out.push(turf.truncate({ type: 'Feature', properties, geometry: { type: geometry.type, coordinates: geometry.coordinates } }, { precision: 6, coordinates: 2 }));
    if (out.length > MAX_FEATURES) throw new Error(`The layer has more than ${MAX_FEATURES} features. Split it, or cut it to the area you work in.`);
  }
  if (!out.length) throw new Error('The file has no features with a geometry.');
  return out;
}

/** Split features into pieces of at most `maxBytes` of JSON each. Throws if the whole layer is over the limit. */
export function chunkFeatures(features, maxBytes = CHUNK_BYTES, maxTotal = MAX_LAYER_BYTES) {
  const chunks = [[]];
  let size = 0;
  let total = 0;
  for (const feature of features) {
    const b = bytes(feature) + 1;
    if (b > maxBytes) throw new Error(`"${feature.properties?.name ?? 'A feature'}" is too detailed to store (${Math.round(b / 1024)} kB). Simplify the layer and try again.`);
    total += b;
    if (total > maxTotal) throw new Error(`The layer is larger than ${Math.round(maxTotal / 1e6)} MB. Simplify it, or cut it to the area you work in.`);
    if (size + b > maxBytes) { chunks.push([]); size = 0; }
    chunks.at(-1).push(feature);
    size += b;
  }
  return chunks;
}

/** [W, S, E, N] from an untrusted caller, for a catalogue fetch: real numbers, in order, at most 1° on a side. */
export function cleanBbox(input) {
  const box = Array.isArray(input) ? input.map(Number) : [];
  const [w, s, e, n] = box;
  if (box.length !== 4 || box.some((v) => !Number.isFinite(v)) || w >= e || s >= n || Math.abs(w) > 180 || Math.abs(e) > 180 || Math.abs(s) > 90 || Math.abs(n) > 90) {
    throw new Error('The map area was not understood.');
  }
  if (e - w > 1 || n - s > 1) throw new Error('The map area is too large. Zoom in and try again.');
  return box.map((v) => Math.round(v * 1e5) / 1e5);
}
