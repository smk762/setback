// Whether a job can be dispatched, and what can go next, as the agent and the MCP tools report it. The same two
// holds as the dispatch gate: a blocking finding, then a work item the job waits for. Pure; unit-tested.
import { dispatchVerdict } from './gate.js';
import { KIND_LABEL } from './photos.js';

const named = (b) => `${b.key} (${b.status})`;
const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/**
 * @param p        the job's entity property value: status and finding counts
 * @param waitsFor open work items that hold it (sequence.js)
 * @returns {{ dispatch: 'held' | 'can be dispatched', dispatchReason: string }}
 */
export function dispatchAnswer(p, waitsFor = []) {
  const blocked = p.status === 'blocked';
  if (!waitsFor.length) return { dispatch: blocked ? 'held' : 'can be dispatched', dispatchReason: dispatchVerdict(p.status, p) };
  const waits = `waits for ${list(waitsFor.map(named))}`;
  return {
    dispatch: 'held',
    dispatchReason: blocked ? `${dispatchVerdict(p.status, p)} It also ${waits}.` : `This job cannot pass the dispatch check: it ${waits}.`,
  };
}

const RISK = ['Extreme', 'High', 'Medium', 'Low'];
const riskRank = (r) => (RISK.includes(r) ? RISK.indexOf(r) : RISK.length);

/**
 * Jobs split into those that can go and those that are held. Ready jobs are in the order to
 * send them: earliest due date first, then highest risk, then key. A job with no due date comes last.
 * @param jobs [{ key, summary, dueDate, risk, p, waitsFor }]
 */
export function dispatchPlan(jobs) {
  const open = jobs.map((j) => ({ ...j, ...dispatchAnswer(j.p, j.waitsFor) }));
  const order = (a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || riskRank(a.risk) - riskRank(b.risk) || a.key.localeCompare(b.key, 'en', { numeric: true });
  open.sort(order);
  return { ready: open.filter((j) => j.dispatch !== 'held'), held: open.filter((j) => j.dispatch === 'held') };
}

// --- The "To dispatch" checklist ---------------------------------------------------------------------------
// One line per thing that holds a job, each with its way out, ticked once it no longer holds. The work item panel
// and the Field map's job card both show it, so they say the same words. It reads the same holds as the dispatch
// gate (gate.js, sequence.js): the job's location, its open blocks, and the work items it waits for. Warnings and
// loops are listed without a tick: they hold nothing.
const article = (word) => (/^[AEIOU]/i.test(word) ? `an ${word}` : `a ${word}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const NOT_CLEARABLE = 'Cannot be cleared on evidence: change the job area, or wait for the layer to change.';

/** The photo kind a clearable layer asks for, as a phrase: 'an Assessment photo', or 'a field photo' for any kind. */
export const photoNeeded = (layer) => (layer?.clearKind && KIND_LABEL[layer.clearKind] ? `${article(KIND_LABEL[layer.clearKind])} photo` : 'a field photo');

/**
 * @param o.located  whether the job has a location (at least one shape)
 * @param o.findings the job's findings, clearances named (clearance.js `withNames`)
 * @param o.layers   Map of layer id → layer, for `clearable` and `clearKind`
 * @param o.photos   this work item's field photos, as [{ kind }]
 * @param o.sequence { waitsFor, loop, done } from sequence.js (each { key, status }); missing when not read
 * @param o.key      the work item's key, for the loop line
 * @returns {{ holds: number, summary: string, items: { type: string, done: boolean | null, text: string, way: string | null,
 *   finding?: number, action?: 'clear', key?: string }[] }} `finding` is the index in `findings`; `done` null is a note
 */
export function dispatchChecklist({ located = true, findings = [], layers = new Map(), photos = [], sequence = null, key = 'This work item' } = {}) {
  const items = [];
  const held = []; // names of what still holds, for the summary
  if (!located) {
    items.push({ type: 'location', done: false, text: 'No job location', way: "Draw the job's location." });
    held.push('no job location');
  }
  (located ? findings : []).forEach((f, finding) => {
    if (f.rule !== 'block') return;
    const text = `${f.layerName}${f.featureName ? ` · ${f.featureName}` : ''}${f.part ? ` · shape ${f.part}` : ''}`;
    if (f.cleared) {
      const c = f.cleared;
      const kind = KIND_LABEL[c.evidence?.kind ?? c.kind];
      const caption = c.evidence?.caption ?? c.caption;
      const by = c.by?.name ?? (typeof c.by === 'string' ? c.by : 'a planner');
      items.push({ type: 'block', done: true, finding, text, way: `Cleared by ${by} on the ${kind ? `${kind} ` : ''}photo${caption ? ` "${caption}"` : ''}.` });
      return;
    }
    held.push(f.layerName);
    const layer = layers.get(f.layerId);
    if (!layer?.clearable) {
      items.push({ type: 'block', done: false, finding, text, way: NOT_CLEARABLE });
      return;
    }
    const needed = photoNeeded(layer);
    const fit = photos.filter((p) => !layer.clearKind || p.kind === layer.clearKind);
    const way = fit.length
      ? `${needed[0].toUpperCase()}${needed.slice(1)} from this work item has arrived: a planner can accept it as cleared.`
      : `Needs ${needed} from this work item: ${photos.length && layer.clearKind ? `it has ${plural(photos.length, 'photo')}, none of that kind.` : 'none has arrived yet.'}`;
    items.push({ type: 'block', done: false, finding, text, way, ...(fit.length ? { action: 'clear' } : {}) });
  });
  for (const b of sequence?.waitsFor ?? []) {
    items.push({ type: 'sequence', done: false, key: b.key, text: `Waits for ${b.key} (${b.status})`, way: 'Finish it first.' });
    held.push(b.key);
  }
  for (const b of sequence?.done ?? []) items.push({ type: 'sequence', done: true, key: b.key, text: `Waits for ${b.key} (${b.status})`, way: 'Finished.' });
  if (sequence?.loop?.length) {
    items.push({ type: 'loop', done: null, text: `${key} and ${list(sequence.loop.map((b) => b.key))} wait for each other`, way: 'That link is not enforced. Remove one of the "is blocked by" links.' });
  }
  const warnings = located ? findings.filter((f) => f.rule === 'warn').length : 0;
  if (warnings) items.push({ type: 'warnings', done: null, text: `${plural(warnings, 'warning')}: read before dispatch`, way: null });
  // A layer named twice is one name with its count: "Hotspot cordon (2)".
  const counted = [...new Set(held)].map((n) => { const c = held.filter((h) => h === n).length; return c > 1 ? `${n} (${c})` : n; });
  const summary = held.length ? `${plural(held.length, 'hold')} left: ${list(counted)}.` : 'Ready to dispatch: nothing holds this job.';
  return { holds: held.length, summary, items };
}

/**
 * The photo kind to preselect when a photo is added to a work item: the kind its first open clearable block asks
 * for, with the layer's name for the reason shown. Null when no open block asks for a kind.
 */
export function kindToClear(findings, layers) {
  for (const f of findings ?? []) {
    if (f.rule !== 'block' || f.cleared) continue;
    const layer = layers.get(f.layerId);
    if (layer?.clearable && layer.clearKind) return { kind: layer.clearKind, layerName: f.layerName, needed: photoNeeded(layer) };
  }
  return null;
}

/**
 * The projects that have SetBack jobs, with a count of jobs by check status, for the project-list tool. An agent
 * outside Jira has no "current project", and people name a project ("Post-Incident Clean Up"), not its key.
 * @param jobs     [{ projectKey, projectName, status }] one per job (a work item with a saved check)
 * @param contains optional part of a project's name or key, matched without regard to case
 * @returns [{ projectKey, projectName, jobs, blocked, warn, clear }] by project key
 */
export function projectSummary(jobs, contains = '') {
  const want = String(contains ?? '').trim().toLowerCase();
  const byKey = new Map();
  for (const { projectKey, projectName, status } of jobs) {
    if (!projectKey) continue;
    const row = byKey.get(projectKey) ?? byKey.set(projectKey, { projectKey, projectName: projectName ?? projectKey, jobs: 0, blocked: 0, warn: 0, clear: 0 }).get(projectKey);
    row.jobs += 1;
    if (status in { blocked: 1, warn: 1, clear: 1 }) row[status] += 1;
  }
  return [...byKey.values()]
    .filter((r) => !want || r.projectName.toLowerCase().includes(want) || r.projectKey.toLowerCase().includes(want))
    .sort((a, b) => a.projectKey.localeCompare(b.projectKey));
}
