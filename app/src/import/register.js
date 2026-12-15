// Rapid risk assessment (RRAT) register import: turn the rows of a risk register into proposed work items.
// Pure and deterministic. Nothing here talks to Jira; the resolver creates the work items from this output.
//
// The register format follows the columns agencies publish: Theme; Value/Asset; Threat; Trigger; Result of
// threat; Risk; Proposed Risk Treatment; Treated likelihood; Treated consequence; Residual risk, with a priority
// of "as soon as possible", "within 3 months" or "within 12 months".

/** Parse CSV text (RFC 4180: quoted fields, doubled quotes, embedded newlines, CRLF, optional BOM) into rows. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') field += '"', i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') row.push(field), (field = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field), (field = '');
      rows.push(row), (row = []);
    } else field += c;
  }
  if (field !== '' || row.length) row.push(field), rows.push(row);
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

const key = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const COLUMNS = {
  ref: ['ref', 'no', 'id', 'riskno', 'riskid', 'number'],
  theme: ['theme'],
  asset: ['valueasset', 'valueorasset', 'value', 'asset'],
  threat: ['threat'],
  trigger: ['trigger'],
  result: ['resultofthreat', 'result'],
  risk: ['risk', 'riskrating', 'inherentrisk'],
  treatment: ['proposedrisktreatment', 'risktreatment', 'treatment', 'proposedtreatment'],
  priority: ['priority', 'timeframe', 'timing'],
  treatedLikelihood: ['treatedlikelihood'],
  treatedConsequence: ['treatedconsequence'],
  residualRisk: ['residualrisk'],
};
const REQUIRED = ['asset', 'risk', 'treatment'];

/** Map a header row to canonical column names. Returns { index: { name: columnIndex }, missing: [names] }. */
export function mapColumns(header) {
  const index = {};
  header.forEach((h, i) => {
    const k = key(h);
    for (const [name, aliases] of Object.entries(COLUMNS)) if (!(name in index) && aliases.includes(k)) index[name] = i;
  });
  return { index, missing: REQUIRED.filter((name) => !(name in index)) };
}

const RISKS = ['Extreme', 'High', 'Medium', 'Low'];
/** Normalise a risk rating to Extreme, High, Medium or Low; null if it is none of them. */
export const riskRating = (text) => RISKS.find((r) => key(text) === r.toLowerCase() || key(text) === `${r.toLowerCase()}risk`) ?? null;

/** The priority bucket in a piece of text: 'asap', '3m', '12m' or null. */
export function priorityBucket(text) {
  const t = String(text ?? '').toLowerCase();
  if (/as soon as possible|\basap\b|immediate/.test(t)) return 'asap';
  if (/within\s+(3|three)\s+months/.test(t)) return '3m';
  if (/within\s+(12|twelve)\s+months|within\s+(a|one|1)\s+year/.test(t)) return '12m';
  return null;
}

const iso = (d) => d.toISOString().slice(0, 10);
function addMonths(date, months) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(date.getUTCDate(), lastDay)); // 30 Nov + 3 months is 28 or 29 Feb, not 2 Mar
  return d;
}

/**
 * Due date (ISO yyyy-mm-dd) for a bucket, counted from the assessment date. "As soon as possible" has no fixed
 * meaning, so its length in days is a setting (`asapDays`, default 14).
 */
export function dueDate(bucket, assessmentDate, { asapDays = 14 } = {}) {
  const start = new Date(`${assessmentDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) throw new Error(`Assessment date "${assessmentDate}" is not a date (use yyyy-mm-dd).`);
  if (bucket === 'asap') return iso(new Date(start.getTime() + asapDays * 86_400_000));
  if (bucket === '3m') return iso(addMonths(start, 3));
  if (bucket === '12m') return iso(addMonths(start, 12));
  return null;
}

/** Weather a trigger depends on: any of 'rain', 'wind', 'heat'. Thresholds are set by the planner, not here. */
export function weatherTriggers(text) {
  const t = String(text ?? '').toLowerCase();
  return [
    /rain|storm|runoff|run-off|flood/.test(t) && 'rain',
    /wind/.test(t) && 'wind',
    /\bhot\b|\bdry\b|heat|fire weather/.test(t) && 'heat',
  ].filter(Boolean);
}

const REF = /\bR\d{1,3}\b/g;
/**
 * Sequencing a treatment's wording implies. "…only after heritage inspection (R07)" makes R07 a predecessor of
 * this row; "…before hazard tree works (R01)" makes this row a predecessor of R01.
 * Returns { after: [refs this row waits for], before: [refs that wait for this row] }.
 */
export function impliedSequence(text) {
  const out = { after: [], before: [] };
  for (const m of String(text ?? '').matchAll(REF)) {
    const lead = text.slice(Math.max(0, m.index - 60), m.index).toLowerCase();
    const after = Math.max(lead.lastIndexOf('after'), lead.lastIndexOf('once'), lead.lastIndexOf('following'), lead.lastIndexOf('subject to'));
    const before = Math.max(lead.lastIndexOf('before'), lead.lastIndexOf('prior to'));
    if (after < 0 && before < 0) continue;
    (after > before ? out.after : out.before).push(m[0]);
  }
  return out;
}

const STOP = new Set(['the', 'and', 'of', 'at', 'in', 'on', 'to', 'a', 'an', 'along', 'for', 'side', 'with', 'from']);
const tokens = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t && !STOP.has(t))
    .map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t));

/**
 * Propose asset features for a register's Value/Asset text, by name. Assets: [{ id, name }].
 * A candidate's score is the share of the asset name's words found in the text. Confidence is
 *   'exact'    the text is the asset's name (ignoring case, punctuation and plurals)
 *   'likely'   every word of the asset's name appears in the text
 *   'possible' at least half of them do
 * Returns up to `limit` candidates, best first: more of the name matched, then longer names (more specific).
 * These are proposals for a planner to confirm; nothing is linked on a name alone.
 */
export function matchAssets(text, assets, { limit = 3 } = {}) {
  const have = new Set(tokens(text));
  const textKey = tokens(text).join(' ');
  return assets
    .map((asset) => {
      const want = tokens(asset.name);
      const hit = want.filter((t) => have.has(t)).length;
      const score = want.length ? hit / want.length : 0;
      const confidence = want.join(' ') === textKey ? 'exact' : score === 1 ? 'likely' : score >= 0.5 ? 'possible' : null;
      return { assetId: asset.id, name: asset.name, score: Math.round(score * 100) / 100, matched: hit, confidence };
    })
    .filter((c) => c.confidence)
    .sort((a, b) => (b.confidence === 'exact') - (a.confidence === 'exact') || b.score - a.score || b.matched - a.matched || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ matched, ...c }) => c);
}

const cell = (row, i) => (i === undefined ? '' : String(row[i] ?? '').replace(/\s+/g, ' ').trim());
const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/**
 * Read a register (CSV text) into proposed work items.
 * options: { assessmentDate: 'yyyy-mm-dd' (required), asapDays, assets: [{ id, name }] }
 * Returns { items, problems, columns }. Each item:
 *   { ref, row, theme, asset, threat, trigger, result, risk, treatment, priority, bucket, dueDate, weather,
 *     waitsFor: [refs], treatedLikelihood, treatedConsequence, residualRisk, summary, candidates, warnings }
 * `problems` lists what stops the import (missing columns); per-row doubts are in each item's `warnings`.
 */
export function readRegister(csvText, { assessmentDate, asapDays = 14, assets = [] } = {}) {
  const rows = parseCsv(csvText);
  if (!rows.length) return { items: [], problems: ['The file has no rows.'], columns: {} };
  const { index, missing } = mapColumns(rows[0]);
  if (missing.length) {
    const names = { asset: 'Value/Asset', risk: 'Risk', treatment: 'Proposed Risk Treatment' };
    return { items: [], problems: [`Missing column${missing.length > 1 ? 's' : ''}: ${missing.map((m) => names[m]).join(', ')}.`], columns: index };
  }
  const items = rows.slice(1).map((r, n) => {
    const get = (name) => cell(r, index[name]);
    const warnings = [];
    const treatment = get('treatment');
    const bucket = priorityBucket(get('priority')) ?? priorityBucket(treatment);
    if (!bucket) warnings.push('No priority found (as soon as possible, within 3 months, within 12 months): no due date set.');
    const risk = riskRating(get('risk'));
    if (!risk) warnings.push(`Risk "${get('risk')}" is not Extreme, High, Medium or Low.`);
    if (!treatment) warnings.push('No treatment text.');
    const candidates = matchAssets(get('asset'), assets);
    if (!candidates.length) warnings.push('No asset on the map matches this row by name: choose or draw its location.');
    return {
      ref: get('ref') || `R${String(n + 1).padStart(2, '0')}`,
      row: n + 2, // 1-based line in the file, counting the header
      theme: get('theme'),
      asset: get('asset'),
      threat: get('threat'),
      trigger: get('trigger'),
      result: get('result'),
      risk,
      treatment,
      priority: get('priority'),
      bucket,
      dueDate: bucket ? dueDate(bucket, assessmentDate, { asapDays }) : null,
      weather: weatherTriggers(get('trigger')),
      treatedLikelihood: get('treatedLikelihood'),
      treatedConsequence: get('treatedConsequence'),
      residualRisk: riskRating(get('residualRisk')),
      summary: clip(`${get('asset')}: ${treatment}`, 200),
      candidates,
      warnings,
      sequence: impliedSequence(treatment),
    };
  });
  // A row is known by its ref: its location choice, its work item and its links. Two rows with one ref would be
  // mixed up, so the file is refused until each ref is unique.
  const seen = new Set();
  const repeated = [...new Set(items.filter((it) => seen.has(it.ref) || !seen.add(it.ref)).map((it) => it.ref))];
  if (repeated.length) {
    return { items: [], problems: [`More than one row has the ref ${repeated.join(', ')}. Give each row its own ref and try again.`], columns: index };
  }
  // Resolve sequencing both ways into one list per item, keeping only references to rows that exist.
  const byRef = new Map(items.map((it) => [it.ref, it]));
  for (const it of items) it.waitsFor = [];
  for (const it of items) {
    for (const ref of it.sequence.after) if (byRef.has(ref) && ref !== it.ref) it.waitsFor.push(ref);
    for (const ref of it.sequence.before) if (byRef.has(ref) && ref !== it.ref) byRef.get(ref).waitsFor.push(it.ref);
  }
  for (const it of items) {
    it.waitsFor = [...new Set(it.waitsFor)].sort();
    delete it.sequence;
  }
  return { items, problems: [], columns: index };
}
