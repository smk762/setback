// Fail if the Custom UI resource is getting close to Forge's 100 MB per-resource limit.
//   node tools/check-bundle.mjs [limitMB=80]
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../static/map/dist/', import.meta.url));
const limitMB = Number(process.argv[2] ?? 80);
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
const mb = (n) => (n / 1e6).toFixed(1);
const total = files.reduce((n, [, size]) => n + size, 0);
for (const [path, size] of files.sort((a, b) => b[1] - a[1]).slice(0, 5)) console.log(`${mb(size).padStart(7)} MB  ${path}`);
console.log(`${mb(total).padStart(7)} MB  total in static/map/dist (limit ${limitMB} MB; Forge caps a resource at 100 MB)`);
if (total > limitMB * 1e6) {
  console.error(`Bundle is over ${limitMB} MB.`);
  process.exit(1);
}
