// Fail if the Custom UI resource is getting close to Forge's 100 MB per-resource limit.
//   node tools/check-bundle.mjs [limitMB=80] [--require-tiles]
// --require-tiles: also fail when the basemap tiles are missing. They are gitignored, so a build made in a fresh
// clone or a git worktree has none, and a deploy of it shows a map with no streets.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../static/map/dist/', import.meta.url));
const args = process.argv.slice(2);
const limitMB = Number(args.find((a) => !a.startsWith('--')) ?? 80);
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walk(path);
    else files.push([path.slice(dist.length), st.size]);
  }
};
walk(dist);
if (args.includes('--require-tiles')) {
  const missing = ['tiles/act-basemap.pmtiles', 'tiles/act-relief.pmtiles'].filter((t) => !files.some(([path]) => path === t));
  if (missing.length) {
    console.error(`Missing from static/map/dist: ${missing.join(', ')}. Run tools/fetch-tiles.sh (or build in the main checkout), then npm run build:ui.`);
    process.exit(1);
  }
}
// Restricted layers must never reach the browser: fail if one is bundled into the built UI.
const leaked = files.filter(([path]) => /\.(js|html|json|map)$/.test(path) && /layers\/restricted|restricted:\s*(!0|true)/.test(readFileSync(join(dist, path), 'utf8')));
if (leaked.length) {
  console.error(`Restricted layer data found in the Custom UI bundle: ${leaked.map(([p]) => p).join(', ')}`);
  process.exit(1);
}
const mb = (n) => (n / 1e6).toFixed(1);
const total = files.reduce((n, [, size]) => n + size, 0);
for (const [path, size] of files.sort((a, b) => b[1] - a[1]).slice(0, 5)) console.log(`${mb(size).padStart(7)} MB  ${path}`);
console.log(`${mb(total).padStart(7)} MB  total in static/map/dist (limit ${limitMB} MB; Forge caps a resource at 100 MB)`);
if (total > limitMB * 1e6) {
  console.error(`Bundle is over ${limitMB} MB.`);
  process.exit(1);
}
