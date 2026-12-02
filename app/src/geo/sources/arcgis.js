// Read features from an ArcGIS feature service, for the layer catalogue and tools/fetch-act-layers.mjs.
// The services are asked for their native grid (GDA2020 / MGA) and converted to GDA2020 longitude/latitude with
// the app's own projection, so no server-side datum transform is involved.
import * as turf from '@turf/turf';

const round = (n) => Math.round(n * 1e6) / 1e6; // 6 decimals of a degree is about 0.1 m
const signedArea = (ring) => ring.reduce((sum, p, i) => (i ? sum + (ring[i - 1][0] * p[1] - p[0] * ring[i - 1][1]) : 0), 0) / 2;

/**
 * Esri JSON geometry in grid coordinates → GeoJSON geometry in longitude/latitude, or null if it has no usable
 * shape. `inverse` is the grid's inverse projection.
 */
export function esriToGeometry(g, inverse) {
  const toLonLat = ([e, n]) => inverse([e, n]).map(round);
  if (g.x != null) return { type: 'Point', coordinates: toLonLat([g.x, g.y]) };
  if (g.points) return { type: 'MultiPoint', coordinates: g.points.map(toLonLat) };
  if (g.paths) {
    const lines = g.paths.map((p) => p.map(toLonLat));
    return lines.length === 1 ? { type: 'LineString', coordinates: lines[0] } : { type: 'MultiLineString', coordinates: lines };
  }
  // Esri outer rings run clockwise (negative signed area), holes anticlockwise. Attach each hole to the outer
  // ring that contains its first vertex; GeoJSON wants outers anticlockwise, so every ring is reversed.
  const outers = [];
  const holes = [];
  // A ring needs four points (three corners and the closing one); services do publish slivers with fewer.
  for (const ring of g.rings) if (ring.length >= 4) (signedArea(ring) <= 0 ? outers : holes).push(ring);
  if (!outers.length) return null;
  const polys = outers.map((r) => [r]);
  for (const hole of holes) {
    const owner = polys.find(([outer]) => turf.booleanPointInPolygon(hole[0], turf.polygon([outer])));
    (owner ?? polys[0])?.push(hole);
  }
  const coords = polys.map((rings) => rings.map((r) => [...r].reverse().map(toLonLat)));
  return coords.length === 1 ? { type: 'Polygon', coordinates: coords[0] } : { type: 'MultiPolygon', coordinates: coords };
}

/**
 * Every feature of a service layer that meets a lon/lat box [W, S, E, N], as raw Esri features in the grid `crs`
 * ({ code: 'EPSG:7855', forward, inverse }). Pages until done; throws once more than `maxFeatures` have come back.
 */
export async function queryService({ base, service, where = '1=1', fields = ['*'], bbox, crs, fetchFn, maxFeatures = Infinity }) {
  const wkid = crs.code.replace('EPSG:', '');
  const [w, s] = crs.forward([bbox[0], bbox[1]]);
  const [e, n] = crs.forward([bbox[2], bbox[3]]);
  const out = [];
  for (let offset = 0; ; ) {
    const params = new URLSearchParams({
      where,
      outFields: fields.join(','),
      geometry: `${w},${s},${e},${n}`,
      geometryType: 'esriGeometryEnvelope',
      inSR: wkid,
      outSR: wkid,
      spatialRel: 'esriSpatialRelIntersects',
      orderByFields: 'OBJECTID',
      resultOffset: String(offset),
      f: 'json',
    });
    const res = await fetchFn(`${base}/${service}/query?${params}`, { headers: { 'User-Agent': 'layer-fetch' } });
    if (!res.ok) throw new Error(`The data service answered HTTP ${res.status}.`);
    const body = await res.json();
    if (body.error) throw new Error(`The data service reported an error: ${body.error.message ?? JSON.stringify(body.error)}`);
    out.push(...(body.features ?? []));
    if (out.length > maxFeatures) throw new Error(`There are more than ${maxFeatures} features in this view. Zoom in and try again.`);
    if (!body.exceededTransferLimit || !body.features?.length) return out;
    offset = out.length;
  }
}
