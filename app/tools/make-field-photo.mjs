// Turn one of our own photographs into an exercise field photo. Run from app/:
//   node tools/make-field-photo.mjs <source.jpg> <out.jpg> --at <easting>,<northing> [--label <text>] [--taken "YYYY:MM:DD HH:MM:SS"]
//
// The source keeps everything its camera wrote (the real position, the date, the phone model): none of it may be
// published. The picture is redrawn by a headless browser, which writes a JPEG with no metadata at all, scaled to
// at most 1600 px wide and labelled as an exercise photo. Then a new GPS tag is written: the exercise position
// given with --at, on the MGA2020 zone 55 grid, so "Add photo" places it in the working area from its GPS tag.
// The run fails if the output carries any metadata block other than that tag. Keep sources out of the repo.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { measureCrs } from '../src/geo/crs.js';
import { readExif } from '../src/geo/photos.js';
import { geotagJpeg } from './exif-segment.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { at: { type: 'string' }, label: { type: 'string', default: '' }, taken: { type: 'string', default: '2026:12:04 08:30:00' } },
});
const [source, out] = positionals;
if (!source || !out || !values.at) {
  console.error('usage: node tools/make-field-photo.mjs <source.jpg> <out.jpg> --at <easting>,<northing> [--label <text>] [--taken "YYYY:MM:DD HH:MM:SS"]');
  process.exit(2);
}
const [lon, lat] = measureCrs(55).inverse(values.at.split(',').map(Number));
if (!(lon > 149.12 && lon < 149.23 && lat > -35.31 && lat < -35.2)) throw new Error('--at is outside the exercise working area');

const browser = await chromium.launch();
const page = await browser.newPage();
const dataUrl = `data:image/jpeg;base64,${readFileSync(source).toString('base64')}`;
const jpegDataUrl = await page.evaluate(async ({ src, label }) => {
  const img = new Image();
  img.src = src;
  await img.decode(); // drawn upright: the browser applies the camera's orientation tag
  const scale = Math.min(1, 1600 / img.naturalWidth);
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(img.naturalWidth * scale), height: Math.round(img.naturalHeight * scale) });
  const g = canvas.getContext('2d');
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  const band = Math.round(canvas.height * 0.06);
  g.fillStyle = 'rgba(17,17,17,0.78)';
  g.fillRect(0, canvas.height - band, canvas.width, band);
  g.fillStyle = '#fff';
  g.font = `${Math.round(band * 0.45)}px sans-serif`;
  g.textBaseline = 'middle';
  g.fillText(`EXERCISE PHOTO · not a real event${label ? ` · ${label}` : ''}`, band * 0.4, canvas.height - band / 2);
  return canvas.toDataURL('image/jpeg', 0.85);
}, { src: dataUrl, label: values.label });
await browser.close();

const encoded = new Uint8Array(Buffer.from(jpegDataUrl.split(',')[1], 'base64'));
// Walk the header segments up to the image data. The browser's colour profile (APP2 "ICC_PROFILE") is dropped;
// any other metadata segment (APP1–APP15, comments) fails the run, so nothing from the source can pass through.
const kept = [encoded.slice(0, 2)];
let i = 2;
for (; i + 4 < encoded.length && encoded[i] === 0xff && encoded[i + 1] !== 0xda; ) {
  const marker = encoded[i + 1];
  const end = i + 2 + ((encoded[i + 2] << 8) | encoded[i + 3]);
  const icc = marker === 0xe2 && Buffer.from(encoded.slice(i + 4, i + 15)).toString('latin1') === 'ICC_PROFILE';
  if (!icc && ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe)) throw new Error(`redrawn JPEG carries metadata (marker 0x${marker.toString(16)})`);
  if (!icc) kept.push(encoded.slice(i, end));
  i = end;
}
kept.push(encoded.slice(i));
const clean = new Uint8Array(Buffer.concat(kept));
const jpeg = geotagJpeg(clean, { lon, lat, taken: values.taken });
const read = readExif(jpeg);
if (Math.abs(read.lon - lon) > 1e-5 || Math.abs(read.lat - lat) > 1e-5) throw new Error('the written GPS tag does not read back');
writeFileSync(out, jpeg);
console.log(`${out}: ${(jpeg.length / 1024).toFixed(0)} kB, exercise GPS tag ${read.lat.toFixed(5)}, ${read.lon.toFixed(5)}, taken ${values.taken}`);
