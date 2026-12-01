import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import '@geoman-io/leaflet-geoman-free';
import '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css';
import * as turf from '@turf/turf';
import { PMTiles, leafletRasterLayer } from 'pmtiles';
import { leafletLayer as protomapsLayer } from 'protomaps-leaflet';
import './style.css';

window.L = L; // pmtiles' leafletRasterLayer extends the global L

// Spike instrumentation, read by the Playwright check and visible in the panel.
const spike = (window.__spike = { cspViolations: [], tilesLoaded: 0, tileErrors: 0, engine: '', findings: null });
document.addEventListener('securitypolicyviolation', (e) =>
  spike.cspViolations.push(`${e.violatedDirective} ← ${e.blockedURI || 'inline'}`),
);

const IN_FORGE = typeof window.__bridge?.callBridge === 'function';
const status = document.getElementById('status');
const setStatus = () => {
  status.textContent = `engine: ${spike.engine} · tiles ${spike.tilesLoaded} ok / ${spike.tileErrors} err · CSP violations: ${spike.cspViolations.length}`;
};

// Same check engine on both sides: the Forge resolver in Jira, a direct import for local runs.
let local;
async function api(name, payload) {
  // @forge/bridge throws on import outside Atlassian products, so load it only inside Forge.
  if (IN_FORGE) return (await import('@forge/bridge')).invoke(name, payload);
  local ??= await Promise.all([import('../../../src/geo/checks.js'), import('../../../src/geo/sample-layers.js')]).then(
    ([c, s]) => ({ c, layers: s.sampleLayers, indexed: s.sampleLayers.map(c.indexLayer) }),
  );
  if (name === 'getLayers') return local.layers;
  if (name === 'checkGeometry') return local.c.checkJob(payload.geometry, local.indexed);
  throw new Error(`no local stub for ${name}`);
}
spike.engine = IN_FORGE ? 'forge resolver' : 'local';

const map = L.map('map', { zoomControl: true }).setView([-41.279, 174.768], 14);
spike.map = map;
// Jira sizes the iframe after load; keep Leaflet's idea of the container in step.
new ResizeObserver(() => map.invalidateSize()).observe(document.getElementById('map'));

// Both tile sets are PMTiles bundled with the app, read with HTTP range requests from its own origin.
const tileUrl = (name) => new URL(`tiles/${name}`, document.baseURI).href;

// Working basemap: Protomaps vector extract (z0–15), drawn on canvas, no workers or external fetches.
const basemap = protomapsLayer({
  url: tileUrl('wellington-basemap.pmtiles'),
  flavor: 'light',
  lang: 'en',
  maxDataZoom: 15,
  attribution: '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> · Protomaps',
});
basemap.on?.('tileload', () => { spike.basemapTiles = (spike.basemapTiles ?? 0) + 1; });
basemap.addTo(map);

// Relief overlay: an argus-atlas chunk (native z12), toggleable, translucent over the basemap.
const atlas = leafletRasterLayer(new PMTiles(tileUrl('atlas-antique-wellington.pmtiles')), {
  maxNativeZoom: 12,
  maxZoom: 19,
  opacity: 0.45,
  attribution: 'Relief: argus-atlas · Copernicus GLO-30',
});
atlas.on('tileload', () => { spike.tilesLoaded++; setStatus(); });
atlas.on('tileerror', () => { spike.tileErrors++; setStatus(); });
atlas.addTo(map);
L.control.layers(null, { 'Terrain relief (argus-atlas)': atlas }, { position: 'topright' }).addTo(map);

// Constraint layers with their setback buffers drawn dashed.
// A resolver failure must not take the draw tools with it.
let layers = [];
try {
  layers = await api('getLayers');
} catch (e) {
  spike.layerError = String(e);
  document.getElementById('hint').textContent = `Could not load constraint layers: ${e.message ?? e}`;
}
for (const layer of layers) {
  const color = layer.style?.color ?? '#555';
  L.geoJSON({ type: 'FeatureCollection', features: layer.features }, {
    style: { color, weight: 3, fillOpacity: 0.15 },
    onEachFeature: (f, l) => l.bindTooltip(`${layer.name}: ${f.properties?.name ?? ''}`),
  }).addTo(map);
  if (layer.bufferM > 0) {
    L.geoJSON(turf.buffer({ type: 'FeatureCollection', features: layer.features }, layer.bufferM, { units: 'meters' }), {
      style: { color, weight: 1, dashArray: '4 4', fillOpacity: 0.05 },
      interactive: false,
    }).addTo(map);
  }
}

const bounds = L.latLngBounds([]);
map.eachLayer((l) => l instanceof L.GeoJSON && bounds.extend(l.getBounds()));
if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });

map.pm.addControls({
  position: 'topleft',
  drawCircle: false, drawCircleMarker: false, drawText: false, drawRectangle: true,
  cutPolygon: false, rotateMode: false, dragMode: false,
});

const list = document.getElementById('findings');
const RULE_COLOR = { block: '#b3261e', warn: '#b26a00', ok: '#216e4e' };

function describe(f) {
  if (f.kind === 'intersects') {
    if (f.overlapM2 != null) return `${f.overlapM2.toLocaleString('en')} m² inside ${f.featureName}`;
    if (f.lengthInsideM != null) return `${f.lengthInsideM.toLocaleString('en')} m of ${f.featureName} inside the job area`;
    return `Touches ${f.featureName}`;
  }
  return `${f.distanceM} m from ${f.featureName} (setback ${f.bufferM} m)`;
}

function render(findings) {
  list.replaceChildren();
  const items = findings.length ? findings : [{ rule: 'ok' }];
  for (const f of items) {
    const li = document.createElement('li');
    li.className = f.rule;
    const rule = document.createElement('div');
    rule.className = 'rule';
    rule.textContent = f.rule === 'ok' ? 'Clear' : `${f.rule} · ${f.layerName}`;
    const text = document.createElement('div');
    text.textContent = f.rule === 'ok' ? 'No constraints within their setbacks.' : describe(f);
    li.append(rule, text);
    list.append(li);
  }
}

async function check(geometry, shape) {
  const findings = await api('checkGeometry', { geometry });
  spike.findings = findings;
  const worst = findings[0]?.rule ?? 'ok';
  shape?.setStyle?.({ color: RULE_COLOR[worst] ?? '#555', weight: 3 });
  render(findings);
  setStatus();
  return findings;
}
spike.check = check;

// Right-click is "cancel", not the browser menu: it abandons a part-drawn shape and leaves any active mode.
map.getContainer().addEventListener('contextmenu', (e) => {
  e.preventDefault();
  map.pm.disableDraw();
  if (map.pm.globalEditModeEnabled()) map.pm.disableGlobalEditMode();
  if (map.pm.globalRemovalModeEnabled()) map.pm.disableGlobalRemovalMode();
});

map.on('pm:create', ({ layer }) => {
  document.getElementById('hint').hidden = true;
  check(layer.toGeoJSON(), layer);
  layer.on('pm:edit', () => check(layer.toGeoJSON(), layer));
});

setStatus();
