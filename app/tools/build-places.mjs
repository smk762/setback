// Build the search box's place-name list from the bundled basemap: street, suburb, place, feature and water
// names, each with the box it covers. The Custom UI cannot call an outside geocoder, so names come from the
// same OpenStreetMap extract the map is drawn from.
//   node tools/build-places.mjs      (needs static/map/public/tiles/act-basemap.pmtiles; see tools/fetch-tiles.sh)
// Writes static/map/public/places.json, which is committed so the search works without the tiles.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../static/map/package.json', import.meta.url));
const { PMTiles } = require('pmtiles');
const { VectorTile } = require('@mapbox/vector-tile');
const Pbf = require('pbf').default ?? require('pbf');

const EXTENT = [149.0, -35.42, 149.32, -35.14]; // W,S,E,N: the map's BASEMAP_EXTENT
const Z = 15;
const file = new URL('../static/map/public/tiles/act-basemap.pmtiles', import.meta.url);
const out = new URL('../static/map/public/places.json', import.meta.url);

const fd = fs.openSync(file);
const archive = new PMTiles({
  getKey: () => 'basemap',
  getBytes: async (offset, length) => {
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, offset);
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + length) };
  },
});

const n = 2 ** Z;
const tileX = (lon) => Math.floor(((lon + 180) / 360) * n);
const tileY = (lat) => Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
const coordsOf = (g) => (g.type === 'Point' ? [g.coordinates] : g.coordinates.flat(g.type.startsWith('Multi') ? (g.type === 'MultiPolygon' ? 2 : 1) : g.type === 'Polygon' ? 1 : 0));
const boxOf = (g) => {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of coordsOf(g)) {
    box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
  }
  return box;
};
const words = (kind) => String(kind ?? '').replace(/_/g, ' ');
const KIND = {
  roads: () => 'Street',
  places: (p) => ({ suburb: 'Suburb', neighbourhood: 'Neighbourhood', city: 'City', town: 'District' })[p.kind_detail] ?? 'Locality',
  water: (p) => `Water${p.kind_detail || p.kind ? ` (${words(p.kind_detail || p.kind)})` : ''}`,
  pois: (p) => words(p.kind)[0].toUpperCase() + words(p.kind).slice(1),
};

// name + kind -> list of boxes, one per piece found in a tile
const pieces = new Map();
for (let x = tileX(EXTENT[0]); x <= tileX(EXTENT[2]); x++) {
  for (let y = tileY(EXTENT[3]); y <= tileY(EXTENT[1]); y++) {
    const tile = await archive.getZxy(Z, x, y);
    if (!tile?.data) continue;
    const layers = new VectorTile(new Pbf(new Uint8Array(tile.data))).layers;
    for (const layerName of Object.keys(KIND)) {
      const layer = layers[layerName];
      for (let i = 0; i < (layer?.length ?? 0); i++) {
        const feature = layer.feature(i);
        const name = feature.properties.name;
        if (!name || typeof name !== 'string') continue;
        // Bus stops repeat street names, and administrative points repeat the suburbs.
        if (layerName === 'pois' && ['bus_stop', 'administrative'].includes(feature.properties.kind)) continue;
        const key = `${name}\u0000${KIND[layerName](feature.properties)}`;
        if (!pieces.has(key)) pieces.set(key, []);
        pieces.get(key).push(boxOf(feature.toGeoJSON(x, y, Z).geometry));
      }
    }
  }
}

// Pieces of one street join up; the same name 400 m or more away is a different street.
const GAP = 0.004;
const near = (a, b) => a[0] <= b[2] + GAP && b[0] <= a[2] + GAP && a[1] <= b[3] + GAP && b[1] <= a[3] + GAP;
const merge = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const entries = [];
for (const [key, boxes] of pieces) {
  const [name, kind] = key.split('\u0000');
  let clusters = boxes;
  for (let changed = true; changed;) {
    changed = false;
    const next = [];
    for (const box of clusters) {
      const i = next.findIndex((c) => near(c, box));
      if (i < 0) next.push(box);
      else { next[i] = merge(next[i], box); changed = true; }
    }
    clusters = next;
  }
  for (const box of clusters) entries.push({ name, kind, box });
}

// Tell same-named streets apart by the nearest suburb.
const suburbs = entries.filter((e) => e.kind === 'Suburb').map((e) => ({ name: e.name, lon: (e.box[0] + e.box[2]) / 2, lat: (e.box[1] + e.box[3]) / 2 }));
const suburbOf = (box) => {
  const [lon, lat] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  let best = null;
  for (const s of suburbs) {
    const d = ((s.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2 + (s.lat - lat) ** 2;
    if (!best || d < best.d) best = { d, name: s.name };
  }
  return best?.name ?? '';
};
// The repository's pre-commit scan (tools/opsec-scan.sh) blocks some text from being committed. Where its
// untracked pattern file is present, names that would trip it are left out of the list, and only a count is printed.
const blocked = (() => {
  try {
    return fs.readFileSync(new URL('../../.opsec-patterns', import.meta.url), 'utf8').split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .flatMap((line) => { try { return [new RegExp(line.replace(/^\(\?i\)/, ''), /^\(\?i\)/.test(line) ? 'i' : '')]; } catch { return []; } });
  } catch { return []; }
})();
const allowed = (e) => !blocked.some((re) => re.test(e.name) || re.test(`"${e.name}","${e.kind}"`));
const inside = (b) => b[2] >= EXTENT[0] && b[0] <= EXTENT[2] && b[3] >= EXTENT[1] && b[1] <= EXTENT[3];
const round = (v) => Math.round(v * 1e5) / 1e5;
const rows = entries
  .filter((e) => inside(e.box) && allowed(e))
  .sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind) || a.box[0] - b.box[0])
  .map((e) => [e.name, e.kind, e.kind === 'Suburb' ? '' : suburbOf(e.box), ...e.box.map(round)]);

fs.writeFileSync(out, JSON.stringify({
  source: 'Names from OpenStreetMap contributors (ODbL), via the Protomaps basemap extract',
  extent: EXTENT,
  columns: ['name', 'kind', 'nearestSuburb', 'west', 'south', 'east', 'north'],
  places: rows,
}).replace(/\],\[/g, '],\n['));
const left = entries.filter((e) => inside(e.box) && !allowed(e)).length;
if (left) console.log(`${left} name(s) left out by the publish filter.`);
const count = (kind) => rows.filter((r) => r[1] === kind).length;
console.log(`${rows.length} names: ${count('Street')} streets, ${count('Suburb')} suburbs, ${rows.length - count('Street') - count('Suburb')} other. ${(fs.statSync(out).size / 1024).toFixed(0)} kB → ${out.pathname}`);
