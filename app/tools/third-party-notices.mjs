// Writes static/map/public/THIRD-PARTY-NOTICES.txt: the licence text of every production dependency
// bundled into the Custom UI and the Forge functions. MIT, BSD and ISC all require the notice to travel
// with copies of the code, and the minified bundle strips the header comments. Run by `npm run build:ui`.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const roots = [appDir, join(appDir, 'static/map')];
const outFile = join(appDir, 'static/map/public/THIRD-PARTY-NOTICES.txt');

// Licences we have checked as compatible with shipping a closed or open bundle with attribution.
// A dependency under anything else fails the build so it gets a decision, not a silent pass.
const ALLOWED = new Set([
  'MIT', 'ISC', '0BSD', 'BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0', 'Unlicense',
  'Python-2.0',
  '(EDL-1.0 OR EPL-1.0)', // jsts: used under EDL-1.0 (BSD-3-Clause terms)
  'BDS-3-Clause', // splaytree-ts: typo for BSD-3-Clause in its package.json; LICENSE file is BSD-3-Clause
  'SEE LICENSE IN LICENSE.txt', // @forge/*: Atlassian's own SDK, used under the Atlassian developer terms
]);

function licenceOf(pkg) {
  const l = pkg.license ?? pkg.licenses;
  if (typeof l === 'string') return l;
  if (Array.isArray(l)) return l.map((x) => x.type ?? x).join(' OR ');
  return l?.type ?? 'UNKNOWN';
}

const seen = new Map();
for (const root of roots) {
  let listing = '';
  try {
    listing = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: root, encoding: 'utf8' });
  } catch (err) {
    listing = err.stdout ?? ''; // npm ls exits non-zero on peer warnings but still lists the tree
  }
  for (const dir of listing.split('\n').filter((d) => d && d !== root)) {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    const id = `${pkg.name}@${pkg.version}`;
    if (seen.has(id)) continue;
    const file = readdirSync(dir).find((f) => /^(licen[sc]e|copying|notice)(\.|$)/i.test(f));
    seen.set(id, {
      id,
      licence: licenceOf(pkg),
      text: file ? readFileSync(join(dir, file), 'utf8').trim() : '(no licence file in the package)',
    });
  }
}

const entries = [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
const unknown = entries.filter((e) => !ALLOWED.has(e.licence));
if (unknown.length) {
  console.error('Dependencies with a licence that is not on the checked list:');
  for (const e of unknown) console.error(`  ${e.id}: ${e.licence}`);
  process.exit(1);
}

const header = [
  'Third-party software notices',
  '',
  'This app bundles the open-source packages below. Each is used under the licence shown.',
  'Map data and other data sources are credited on the map and listed in DATA.md.',
  '',
].join('\n');
const body = entries
  .map((e) => `${'='.repeat(78)}\n${e.id}\nLicence: ${e.licence}\n${'-'.repeat(78)}\n${e.text}\n`)
  .join('\n');
writeFileSync(outFile, `${header}\n${body}`);
console.log(`THIRD-PARTY-NOTICES.txt: ${entries.length} packages`);
