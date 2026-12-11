// Whether a job can be dispatched, and what can go next, as the agent and the MCP tools report it. The same two
// holds as the dispatch gate: a blocking finding, then a work item the job waits for. Pure; unit-tested.
import { dispatchVerdict } from './gate.js';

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
