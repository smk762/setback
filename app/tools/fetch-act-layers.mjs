// Fetch the ACT Government open-data layers used in the demo, limited to the working area, and write them as
// modules under src/geo/layers/. Run from app/:  node tools/fetch-act-layers.mjs
//
// Source: ACTmapi (ACT Government) ArcGIS feature services, listed on data.gov.au. Licence: CC BY 4.0.
// Acknowledgement, in the form ACTmapi asks for: "<dataset name> from ACTmapi ©Australian Capital Territory",
// with a link to its terms (see DATA.md).
//
// Datum: the services are requested in their native GDA2020 / MGA zone 55 (EPSG:7855) and converted to
// GDA2020 longitude/latitude here with the app's own projection, so no server-side datum transform is involved.
//
// Sensitivity: the heritage register also lists Aboriginal places and objects. The register itself publishes
// those generalised to whole land blocks, without site locations, so that crews and planners can know a block
// needs a heritage check without learning where anything is. They are used the same way here:
//   - every block is dissolved into one "consult" area with no names, ids or attributes;
//   - the area is shown on the map, because people cannot plan around what is not on their map;
//   - a job that meets it gets a "consult before ground disturbance" finding that names no site and gives
//     no measurement.
// Do not add attributes to it. Precise site data, if an agency ever supplies it, belongs in a layer flagged
// `restricted`, which the engine checks on the server and never sends to a browser.
import { mkdirSync, writeFileSync } from 'node:fs';
import * as turf from '@turf/turf';
import { measureCrs } from '../src/geo/crs.js';

const BASE = 'https://services1.arcgis.com/E5n4f1VY84i0xSjy/arcgis/rest/services';
const AREA = [149.12, -35.31, 149.23, -35.2]; // W, S, E, N: Mount Ainslie and Mount Majura
const MGA55 = measureCrs(55);
const OUT = new URL('../src/geo/layers/', import.meta.url);
const round = (n) => Math.round(n * 1e6) / 1e6; // 6 decimals of a degree is about 0.1 m

const LAYERS = [
  {
    file: 'act-heritage.js',
    service: 'ACTGOV_Heritage_Register/FeatureServer/1',
    where: "HRcategory = 'Historic place or object' AND HRstatus LIKE '3 -%' AND DataRestrictions = 'No'",
    fields: ['NAME', 'HeritageID', 'HRcode', 'BLOCK_NUMBER', 'SECTION_NUMBER', 'DIVISION_NAME'],
    props: (a) => ({
      name: a.NAME,
      ref: a.HeritageID ?? a.HRcode ?? null,
      block: [a.DIVISION_NAME, a.SECTION_NUMBER && `section ${a.SECTION_NUMBER}`, a.BLOCK_NUMBER && `block ${a.BLOCK_NUMBER}`].filter(Boolean).join(', '),
    }),
    layer: {
      id: 'act-heritage',
      name: 'Heritage Register (historic places)',
      rule: 'block',
      bufferM: 10,
      accuracyM: 5,
      source: 'ACTGOV Heritage Register, ACTmapi',
      attribution: 'ACTGOV Heritage Register from ACTmapi ©Australian Capital Territory',
      terms: 'https://www.actmapi.act.gov.au/terms-and-conditions',
      style: { color: '#b3261e' },
    },
  },
  {
    file: 'act-heritage-consult.js',
    service: 'ACTGOV_Heritage_Register/FeatureServer/1',
    where: "HRcategory = 'Aboriginal place or object'",
    fields: ['OBJECTID'],
    props: () => ({}),
    dissolve: true,
    layer: {
      id: 'act-heritage-consult',
      name: 'Aboriginal heritage: consult before ground disturbance',
      rule: 'warn',
      consult: true, // yes/no finding with advice: no feature names, no measurements
      bufferM: 0,
      accuracyM: null, // published generalised to land blocks
      advice:
        'This job is on a land block with recorded Aboriginal heritage (ACT Heritage Register). Site details are ' +
        'restricted. Consult the heritage unit and the Representative Aboriginal Organisations before any ground disturbance.',
      source: 'ACTGOV Heritage Register, ACTmapi (published generalised to land blocks)',
      attribution: 'ACTGOV Heritage Register from ACTmapi ©Australian Capital Territory',
      terms: 'https://www.actmapi.act.gov.au/terms-and-conditions',
      style: { color: '#6e5dc6' },
    },
  },
  {
    file: 'act-access-restrictions.js',
    service: 'ACTGOV_ACCESS_RESTRICTIONS/FeatureServer/0',
    where: '1=1',
    fields: ['ROAD_NAME', 'ACCESS', 'VEHICLE_RESTRICTION_FLAG', 'DIVISION_NAME'],
    props: (a) => ({
      name: a.ROAD_NAME ?? (a.ACCESS === 'RESTRICTED' ? 'Restricted track (unnamed)' : 'Track (unnamed)'),
      access: a.ACCESS ?? null,
      vehicleRestriction: a.VEHICLE_RESTRICTION_FLAG === '1',
    }),
    layer: {
      id: 'act-access',
      name: 'Access restrictions',
      rule: 'warn',
      bufferM: 0,
      accuracyM: 5,
      source: 'ACTGOV Access Restrictions, ACTmapi',
      attribution: 'ACTGOV Access Restrictions from ACTmapi ©Australian Capital Territory',
      terms: 'https://www.actmapi.act.gov.au/terms-and-conditions',
      style: { color: '#b26a00' },
    },
  },
  {
    file: 'act-bushfire-prone.js',
    service: 'Bushfire_Prone_Area_Overview_2026/FeatureServer/0',
    where: '1=1',
    fields: ['OBJECTID'],
    props: () => ({ name: 'Bushfire prone area' }),
    clip: true, // very large polygons: cut to the working area and thin to 5 m
    layer: {
      id: 'act-bushfire-prone',
      name: 'Bushfire prone area (2026 overview)',
      rule: 'info',
      context: true, // drawn for orientation, not checked: nearly every job in a reserve is inside it
      bufferM: 0,
      accuracyM: 25,
      source: 'Bushfire Prone Area Overview 2026, ACTmapi',
      attribution: 'Bushfire Prone Area Overview 2026 from ACTmapi ©Australian Capital Territory',
      terms: 'https://www.actmapi.act.gov.au/terms-and-conditions',
      style: { color: '#8a6d3b' },
    },
  },
];

const toLonLat = ([e, n]) => MGA55.inverse([e, n]).map(round);
const signedArea = (ring) => ring.reduce((sum, p, i) => (i ? sum + (ring[i - 1][0] * p[1] - p[0] * ring[i - 1][1]) : 0), 0) / 2;

/** Esri JSON geometry (grid coordinates) → GeoJSON geometry in longitude/latitude. */
function toGeometry(g) {
  if (g.paths) {
    const lines = g.paths.map((p) => p.map(toLonLat));
    return lines.length === 1 ? { type: 'LineString', coordinates: lines[0] } : { type: 'MultiLineString', coordinates: lines };
  }
  // Esri outer rings run clockwise (negative signed area), holes anticlockwise. Attach each hole to the outer
  // ring that contains its first vertex; GeoJSON wants outers anticlockwise, so every ring is reversed.
  const outers = [];
  const holes = [];
  for (const ring of g.rings) (signedArea(ring) <= 0 ? outers : holes).push(ring);
  const polys = outers.map((r) => [r]);
  for (const hole of holes) {
    const owner = polys.find(([outer]) => turf.booleanPointInPolygon(hole[0], turf.polygon([outer])));
    (owner ?? polys[0]).push(hole);
  }
  const coords = polys.map((rings) => rings.map((r) => [...r].reverse().map(toLonLat)));
  return coords.length === 1 ? { type: 'Polygon', coordinates: coords[0] } : { type: 'MultiPolygon', coordinates: coords };
}

async function query(service, where, fields) {
  const [w, s] = MGA55.forward([AREA[0], AREA[1]]);
  const [e, n] = MGA55.forward([AREA[2], AREA[3]]);
  const out = [];
  for (let offset = 0; ; ) {
    const params = new URLSearchParams({
      where,
      outFields: fields.join(','),
      geometry: `${w},${s},${e},${n}`,
      geometryType: 'esriGeometryEnvelope',
      inSR: '7855',
      outSR: '7855',
      spatialRel: 'esriSpatialRelIntersects',
      orderByFields: 'OBJECTID',
      resultOffset: String(offset),
      f: 'json',
    });
    const res = await fetch(`${BASE}/${service}/query?${params}`, { headers: { 'User-Agent': 'layer-fetch-script' } });
    const body = await res.json();
    if (body.error) throw new Error(`${service}: ${JSON.stringify(body.error)}`);
    out.push(...body.features);
    if (!body.exceededTransferLimit) return out;
    offset = out.length;
  }
}

mkdirSync(OUT, { recursive: true });
const fetchedOn = new Date().toISOString().slice(0, 10);
for (const spec of LAYERS) {
  const raw = await query(spec.service, spec.where, spec.fields);
  let features = raw.filter((f) => f.geometry).map((f) => turf.feature(toGeometry(f.geometry), spec.props(f.attributes)));
  if (spec.dissolve) {
    // One shape, no per-record structure: union every block, cut to the working area, thin to 2 m.
    const merged = features.length > 1 ? turf.union(turf.featureCollection(features)) : features[0];
    const cut = turf.bboxClip(merged, AREA);
    features = [turf.truncate(turf.simplify(turf.feature(cut.geometry, {}), { tolerance: 2 / 111_195, highQuality: true }), { precision: 6 })];
  }
  if (spec.clip) {
    features = features
      .map((f) => turf.simplify(turf.bboxClip(f, AREA), { tolerance: 5 / 111_195, highQuality: true }))
      .filter((f) => turf.coordAll(f).length > 3)
      .map((f) => turf.truncate(f, { precision: 6 }));
  }
  const layer = { ...spec.layer, crs: 'EPSG:7844', fetchedOn, area: AREA, filter: spec.where, features };
  const header = `// Generated by tools/fetch-act-layers.mjs on ${fetchedOn}. Do not edit by hand.\n// ${spec.layer.source}. ${spec.layer.attribution}.\n`;
  writeFileSync(new URL(spec.file, OUT), `${header}export default ${JSON.stringify(layer)};\n`);
  const kb = (JSON.stringify(layer).length / 1024).toFixed(0);
  console.log(`${spec.file}: ${features.length} features, ${turf.coordAll(turf.featureCollection(features)).length} vertices, ${kb} kB`);
}
