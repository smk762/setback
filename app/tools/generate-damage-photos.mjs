// Generate the pictures of the sample damage photo layer with argus-darkroom, and label them. Run from app/:
//   DARKROOM_URL=https://… node tools/generate-damage-photos.mjs [--only 03,07]
//
// Each picture is made by FLUX.1 [schnell] (Apache-2.0) from the prompt and seed below, through argus-darkroom,
// which checks the prompt and the image before releasing it. Nothing in them is a real place or a real event. The
// picture is scaled to 576 × 360 (smaller if it must be, to fit), given a band that says it is a generated exercise image, stripped of all
// metadata and kept under the size the app accepts for an embedded picture. What made each one (model, seed,
// prompt, darkroom record id) is written to demo/damage-photos/provenance.json. Then run make-sample-photos.mjs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { only: { type: 'string' } } });
if (!process.env.DARKROOM_URL) {
  console.error('Set DARKROOM_URL to the argus-darkroom service.');
  process.exit(2);
}
// With a trailing slash, so a service under a path (https://host/darkroom) keeps it when the endpoints are added.
const BASE = process.env.DARKROOM_URL.replace(/\/*$/, '/');
const MODEL = 'flux/flux1-schnell-fp8-e4m3fn.safetensors';
const SAMPLING = { sampler: 'euler', scheduler: 'simple', steps: 4, cfg: 1, guidance: 3.5, width: 1024, height: 640 };
const SETTING = 'Documentary photograph taken on a phone at eye level, overcast light, dry Australian eucalypt woodland '
  + 'several weeks after a bushfire: blackened trunks, brown scorched canopy, grey ash on the ground, a few green '
  + 'epicormic shoots. No people, no vehicles, no writing, natural colours.';
// In the order of PHOTOS in make-sample-photos.mjs: [id, what the picture shows, seed step if redrawn].
export const SCENES = [
  ['western-boundary-fence', 'A rural wire boundary fence: four timber posts burnt to charcoal stumps and about sixty metres of slack wire lying on the ground.'],
  ['eastern-boundary-fence', 'A timber fence strainer post burnt through at ground level and leaning over, the fence wires hanging slack on both sides of it.'],
  // A board with any lettering in it gets made-up words, so this one is blank: burnt clean.
  ['trailhead-signs', 'A blank timber board on two timber posts beside a walking track, the board charred black and blistered all over, its face completely bare.', 7],
  ['gully-creek-crossing', 'A concrete pipe culvert under a gravel track where it crosses a small dry creek, the culvert inlet half blocked with ash, sand and burnt branches.'],
  ['ridge-water-tank', 'A green plastic rainwater tank on a ridge, the outlet tap at its base melted and drooping, the tank wall warped by heat near the ground.'],
  ['summit-road', 'The shoulder of a sealed mountain road: a steel guardrail sagging to the ground where its timber posts have burnt away to black stumps, and loose rocks fallen onto the shoulder.', 3],
  ['saddle-fire-trail', 'A large fire-killed eucalyptus tree fallen right across a dirt fire trail, blocking it.'],
  ['northern-containment-line', 'A bulldozed fire break: a wide strip of bare scraped soil running straight down a moderate slope, with windrows of pushed soil and logs along its edges.'],
  ['western-walking-track', 'Timber steps on a bush walking track burnt and collapsed, the timber handrail charred, a small sign lying face down on the ground beside them.'],
  ['summit-lookout', 'The edge of a gravel lookout car park with a timber barrier rail charred black along its length, looking out over a burnt valley.'],
];
const OUT = new URL('../demo/damage-photos/', import.meta.url);
const MAX_JPEG = 44_000; // base64 of this stays under the 60,000 characters isPhotoRef accepts

async function generate(prompt, seed) {
  // No Origin header: darkroom refuses a cross-site write, and a script is not a site.
  const res = await fetch(new URL('generate/stream', BASE), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ user_prompt: prompt, seed, checkpoint: MODEL, sampling: SAMPLING, enforcing_policy: 'default' }),
  });
  if (!res.ok) throw new Error(`darkroom answered HTTP ${res.status}: ${await res.text()}`);
  const text = await res.text();
  let event = null;
  let record = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) event = null; // a blank line ends an event: the next one is 'message' unless it names itself
    else if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:') && event === 'error') throw new Error(`darkroom: ${line.slice(5).trim()}`);
    else if (line.startsWith('data:') && event === 'complete') record = JSON.parse(line.slice(5)).record ?? JSON.parse(line.slice(5));
  }
  if (!record) throw new Error('darkroom sent no record');
  if (record.outcome !== 'passed') throw new Error(`darkroom did not release the image: ${record.outcome} (${record.outcome_reason ?? 'no reason given'})`);
  const image = await fetch(new URL(`image/${record.id}`, BASE));
  if (!image.ok) throw new Error(`darkroom image ${record.id}: HTTP ${image.status}`);
  return { record, png: Buffer.from(await image.arrayBuffer()) };
}

// Scale, label and strip with ImageMagick: the largest size and best quality whose file fits. A busy scene
// (fine burnt grass, wire) can need a smaller picture.
function label(png, n, file) {
  const tmp = join(tmpdir(), `setback-label-${process.pid}.png`);
  writeFileSync(tmp, png);
  const out = fileURLToPath(new URL(file, OUT));
  try {
    for (const [w, h] of [[576, 360], [512, 320], [448, 280]]) {
      for (const quality of [82, 74, 66, 58, 50]) {
        execFileSync('magick', [
          tmp, '-resize', `${w}x${h}^`, '-gravity', 'center', '-extent', `${w}x${h}`,
          '-fill', '#000000b8', '-draw', `rectangle 0,${h - 24} ${w},${h}`,
          '-fill', 'white', '-font', 'DejaVu-Sans', '-pointsize', '13', '-gravity', 'southwest',
          '-annotate', '+10+6', `EXERCISE PHOTO · generated image, not a real event · ${String(n).padStart(2, '0')}`,
          '-strip', '-interlace', 'none', '-sampling-factor', '4:2:0', '-quality', String(quality), out,
        ]);
        const size = readFileSync(out).length;
        if (size <= MAX_JPEG) return { size, w, h, quality };
      }
    }
  } finally {
    rmSync(tmp, { force: true });
  }
  throw new Error(`${file} does not fit in ${MAX_JPEG} bytes even at 448 × 280`);
}

// A render is kept outside the repo, so labelling again (or a run that failed after it) costs no new render.
const CACHE = join(tmpdir(), 'setback-darkroom');
async function render(prompt, seed, n) {
  const key = join(CACHE, `${n}-${createHash('sha256').update(`${MODEL}|${JSON.stringify(SAMPLING)}|${seed}|${prompt}`).digest('hex').slice(0, 16)}`);
  if (existsSync(`${key}.png`)) return { record: JSON.parse(readFileSync(`${key}.json`, 'utf8')), png: readFileSync(`${key}.png`) };
  const result = await generate(prompt, seed);
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(`${key}.png`, result.png);
  writeFileSync(`${key}.json`, JSON.stringify(result.record));
  return result;
}

mkdirSync(OUT, { recursive: true });
const provenanceFile = new URL('provenance.json', OUT);
const fresh = { model: MODEL, licence: 'Apache-2.0 (FLUX.1 [schnell])', generator: 'argus-darkroom', sampling: SAMPLING, setting: SETTING, pictures: {} };
const only = values.only ? new Set(values.only.split(',').map((s) => s.trim().padStart(2, '0'))) : null;
let provenance = existsSync(provenanceFile) ? JSON.parse(readFileSync(provenanceFile, 'utf8')) : fresh;
// The model, sampling and setting at the top are true of every picture: if they have changed, all are made again.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (!same(provenance.model, MODEL) || !same(provenance.sampling, SAMPLING) || provenance.setting !== SETTING) {
  if (only) {
    console.error('The model, sampling or setting differs from provenance.json: run without --only to make every picture again.');
    process.exit(2);
  }
  provenance = fresh;
}
for (const [i, [id, subject, reseed = 0]] of SCENES.entries()) {
  const n = String(i + 1).padStart(2, '0');
  if (only && !only.has(n)) continue;
  const seed = 26_1200 + i + 100 * reseed; // a scene that came out wrong is drawn again with another seed
  const prompt = `${SETTING} ${subject}`;
  process.stdout.write(`${n} ${id} … `);
  const { record, png } = await render(prompt, seed, n);
  const { size, w, h, quality } = label(png, i + 1, `${n}-${id}.jpg`);
  provenance.pictures[`${n}-${id}.jpg`] = { seed, prompt, darkroomRecord: record.id, outcome: record.outcome, size: `${w}x${h}`, quality };
  writeFileSync(provenanceFile, `${JSON.stringify(provenance, null, 1)}\n`);
  console.log(`${w} × ${h}, quality ${quality}, ${size} bytes`);
}
