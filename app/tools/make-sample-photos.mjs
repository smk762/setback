// Write the sample photo data in demo/. Run from app/:  node tools/make-sample-photos.mjs
//   exercise-damage-photos.geojson   a point layer of asset damage photos, for the Map data upload
//   exercise-photo-culvert.jpg       one JPEG with a GPS tag inside the working area, for "Add photo"
//
// The pictures are drawings made here, embedded in the file, and labelled as exercise images. No real
// photograph, place damage or event is shown. Each point sits on a fictional exercise asset.
import { writeFileSync } from 'node:fs';
import { exerciseAssets } from '../src/geo/layers/exercise-assets.js';
import { isPhotoRef, readExif } from '../src/geo/photos.js';
import { geotagJpeg } from './exif-segment.mjs';
import { chromium } from 'playwright';

const asset = (id) => exerciseAssets.features.find((f) => f.properties.id === id);
// A position on the asset: the point itself, a vertex part-way along a line, or a polygon corner.
const on = (id, fraction = 0.5) => {
  const g = asset(id).geometry;
  if (g.type === 'Point') return g.coordinates;
  const coords = g.type === 'LineString' ? g.coordinates : g.coordinates[0];
  return coords[Math.min(coords.length - 1, Math.floor(coords.length * fraction))];
};

// Simple pictograms on a burnt hillside. 320 × 200.
const SCENES = {
  fence: '<path d="M30 150V95M110 158V100M190 150V98M270 156V102" stroke="#3b2a20" stroke-width="7"/><path d="M30 110 110 116 150 150M190 112 270 118M30 130 110 136M205 138 270 134" stroke="#6b6b6b" stroke-width="2" fill="none"/>',
  sign: '<path d="M160 170V70" stroke="#3b2a20" stroke-width="8"/><rect x="100" y="48" width="120" height="56" rx="4" fill="#5a4a3a" stroke="#2a1f18" stroke-width="3"/><path d="M112 66h70M112 82h50" stroke="#2a1f18" stroke-width="5"/><path d="M196 48c10 14 4 30 24 40v16h-30z" fill="#1c1410"/>',
  culvert: '<path d="M0 120h320v30H0z" fill="#5c4b3c"/><ellipse cx="160" cy="150" rx="46" ry="26" fill="#1c1410" stroke="#8a8a8a" stroke-width="6"/><path d="M128 158c20-14 44-14 64 0" stroke="#3b2a20" stroke-width="8" fill="none"/><path d="M100 176c40 10 80 10 120 0" stroke="#4a6b7a" stroke-width="5" fill="none"/>',
  tank: '<rect x="110" y="70" width="100" height="90" rx="6" fill="#70787c" stroke="#2a1f18" stroke-width="3"/><path d="M110 92h100M110 116h100M110 140h100" stroke="#4d5356" stroke-width="3"/><path d="M150 70c-6 22 14 34 4 60 26-12 34-40 20-60z" fill="#1c1410"/><path d="M210 132h30v30" stroke="#3b2a20" stroke-width="6" fill="none"/>',
  guardrail: '<path d="M0 150 320 120v36L0 186z" fill="#4a4a4a"/><path d="M20 128 150 114 196 128 300 100" stroke="#b9bec2" stroke-width="9" fill="none"/><path d="M40 126v34M110 118v36M260 106v36" stroke="#6b6b6b" stroke-width="6"/><circle cx="214" cy="150" r="14" fill="#5a4a3a"/><circle cx="244" cy="158" r="9" fill="#5a4a3a"/>',
  tree: '<path d="M0 160h320v40H0z" fill="#4b3c30"/><path d="M40 150 286 112" stroke="#2a1f18" stroke-width="18" stroke-linecap="round"/><path d="M120 138 96 96M180 128 204 86M236 120 262 92" stroke="#2a1f18" stroke-width="7" stroke-linecap="round"/><path d="M60 60v96" stroke="#1c1410" stroke-width="12"/>',
  earthworks: '<path d="M0 132c60-16 110 10 160-4s100-20 160-6v78H0z" fill="#7a5a3c"/><path d="M0 150c70-10 120 12 170 0s90-16 150-8" stroke="#3b2a20" stroke-width="4" fill="none" stroke-dasharray="14 8"/><path d="M0 172c70-10 120 12 170 0s90-16 150-8" stroke="#3b2a20" stroke-width="4" fill="none" stroke-dasharray="14 8"/>',
  steps: '<path d="M60 176h60v-20h50v-20h50v-20h50" stroke="#3b2a20" stroke-width="9" fill="none"/><path d="M120 156 96 120M220 116l30-34" stroke="#1c1410" stroke-width="7"/><rect x="184" y="62" width="70" height="26" fill="#5a4a3a" transform="rotate(-18 219 75)"/>',
};
const picture = (scene, label) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="640" height="400">
<rect width="320" height="200" fill="#cfc4b4"/><path d="M0 96c50-30 90-10 140-26s110-10 180 6v124H0z" fill="#8f806c"/>
<path d="M0 128c70-18 120 4 190-10s90-6 130 0v82H0z" fill="#6f6152"/>${SCENES[scene]}
<rect y="176" width="320" height="24" fill="#111" fill-opacity=".78"/><text x="8" y="192" font-family="sans-serif" font-size="10" fill="#fff">EXERCISE PHOTO · drawing, not a real event · ${label}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg.replace(/\n/g, '')).toString('base64')}`;
};

const PHOTOS = [
  ['western-boundary-fence', 0.3, 'fence', 'Boundary fence burnt through: 4 posts and about 60 m of wire', 'High', 'Replace posts and restrain'],
  ['eastern-boundary-fence', 0.6, 'fence', 'Strainer post burnt at ground level; wires slack both ways', 'Medium', 'Replace strainer assembly'],
  ['trailhead-signs', 0.5, 'sign', 'Trailhead map sign scorched and unreadable', 'Low', 'Replace sign panel'],
  ['gully-creek-crossing', 0.5, 'culvert', 'Culvert inlet half blocked with ash and debris', 'High', 'Clear before the next rain'],
  ['ridge-water-tank', 0.5, 'tank', 'Poly outlet fitting melted; tank holding but cannot be drawn from', 'Medium', 'Replace outlet and valve'],
  ['summit-road', 0.4, 'guardrail', 'Guardrail posts burnt out over 3 panels; rock fall on the shoulder', 'High', 'Replace posts; clear rock'],
  ['saddle-fire-trail', 0.55, 'tree', 'Fire-killed tree down across the trail', 'High', 'Clear after hazard tree assessment'],
  ['northern-containment-line', 0.5, 'earthworks', 'Dozer line: bare soil on a 15 percent grade, no cross banks yet', 'Medium', 'Respread topsoil; install cross banks'],
  ['western-walking-track', 0.35, 'steps', 'Timber steps and handrail burnt; track closed sign down', 'Medium', 'Rebuild steps; reinstate sign'],
  ['summit-lookout', 0.2, 'sign', 'Lookout barrier rail charred along the car park edge', 'Low', 'Replace rail before reopening'],
];

const features = PHOTOS.map(([id, fraction, scene, name, severity, action], n) => {
  const [lon, lat] = on(id, fraction);
  const photo = picture(scene, `${String(n + 1).padStart(2, '0')}`);
  if (!isPhotoRef(photo)) throw new Error(`picture ${n + 1} would be refused on upload (${photo.length} characters)`);
  return {
    type: 'Feature',
    properties: { name, asset: asset(id).properties.name, severity, action, takenAt: `2026-12-0${1 + (n % 2)}T${String(8 + n).padStart(2, '0')}:1${n}:00`, photo },
    geometry: { type: 'Point', coordinates: [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6] },
  };
});
const out = new URL('../demo/exercise-damage-photos.geojson', import.meta.url);
writeFileSync(out, `${JSON.stringify({ type: 'FeatureCollection', name: 'Exercise asset damage photos', features }, null, 1)}\n`);
console.log(`${features.length} photo points, ${(JSON.stringify(features).length / 1024).toFixed(0)} kB → ${out.pathname}`);

// One real JPEG with a GPS tag, as a phone would write it: the culvert drawing, placed on the exercise culvert.
// The drawing is turned into a JPEG by a headless browser; the EXIF block is added to the bytes afterwards.
const [lon, lat] = on('gully-creek-crossing');
const browser = await chromium.launch();
const page = await browser.newPage();
const jpegDataUrl = await page.evaluate(async (src) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 800 });
  canvas.getContext('2d').drawImage(img, 0, 0, 1280, 800);
  return canvas.toDataURL('image/jpeg', 0.85);
}, picture('culvert', 'culvert inlet'));
await browser.close();
const jpeg = geotagJpeg(new Uint8Array(Buffer.from(jpegDataUrl.split(',')[1], 'base64')), { lon, lat, taken: '2026:12:02 10:15:00' });
const read = readExif(jpeg);
if (Math.abs(read.lon - lon) > 1e-5 || Math.abs(read.lat - lat) > 1e-5) throw new Error(`the GPS tag reads back as ${read.lat}, ${read.lon}`);
const photoOut = new URL('../demo/exercise-photo-culvert.jpg', import.meta.url);
writeFileSync(photoOut, jpeg);
console.log(`geotagged JPEG at ${read.lat}, ${read.lon} (the exercise culvert), ${(jpeg.length / 1024).toFixed(0)} kB → ${photoOut.pathname}`);
