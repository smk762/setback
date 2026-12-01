// Measurement CRS. Geometry is stored as GDA2020 longitude/latitude (EPSG:7844); every distance, area and
// length is measured on the MGA2020 grid (transverse Mercator on GRS80, 6° zones), in metres.
// Web Mercator is never used for measurement.
import proj4 from 'proj4';

const GEOGRAPHIC = '+proj=longlat +ellps=GRS80 +no_defs';
const cache = new Map();

/** The 6° grid zone containing a longitude (MGA2020 zones are 46–59, 108°E to 156°E). */
export const zoneForLongitude = (lon) => Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));

/**
 * The measurement CRS for a zone: { zone, code, name, forward([lon, lat]) → [E, N], inverse([E, N]) → [lon, lat] }.
 * Inside Australia's zones this is MGA2020 (EPSG:7846–7859); elsewhere the same projection without an MGA code.
 */
export function measureCrs(zone) {
  if (!cache.has(zone)) {
    const p = proj4(GEOGRAPHIC, `+proj=utm +zone=${zone} +south +ellps=GRS80 +units=m +no_defs`);
    const mga = zone >= 46 && zone <= 59;
    cache.set(zone, {
      zone,
      code: mga ? `EPSG:${7800 + zone}` : null,
      name: mga ? `MGA2020 zone ${zone}` : `UTM zone ${zone}S (GRS80)`,
      forward: (c) => p.forward([c[0], c[1]]),
      inverse: (c) => p.inverse([c[0], c[1]]),
    });
  }
  return cache.get(zone);
}

/** The measurement CRS for a [w, s, e, n] bbox: the zone under its centre. */
export const measureCrsForBbox = ([w, , e]) => measureCrs(zoneForLongitude((w + e) / 2));

const mapCoords = (coords, fn) => (typeof coords[0] === 'number' ? fn(coords) : coords.map((c) => mapCoords(c, fn)));

/** A copy of a GeoJSON Feature with every coordinate passed through `fn`. Properties are kept. */
export const reproject = (feature, fn) => ({
  type: 'Feature',
  properties: feature.properties ?? {},
  geometry: { type: feature.geometry.type, coordinates: mapCoords(feature.geometry.coordinates, fn) },
});
