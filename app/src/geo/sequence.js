// Sequence: a work item that waits for others, read from Jira's "is blocked by" links. Pure; unit-tested.
// The dispatch gate holds a job while a work item it waits for is not done. A link that is part of a loop
// (A waits for B and B waits for A, or a longer ring) can never be satisfied, so it is reported and not enforced.
// The links that are enforced therefore never form a loop, and there is always an order the jobs can be done in.

/**
 * The work items this one waits for, from a Jira issue as returned with fields=issuelinks.
 * On the waiting item, the link carries the blocker as `inwardIssue`.
 * @returns {{ key: string, summary: string, status: string, done: boolean }[]}
 */
export function blockersOf(issue) {
  const seen = new Map();
  for (const link of issue?.fields?.issuelinks ?? []) {
    const other = link?.inwardIssue;
    if (!other?.key) continue;
    if (!/^blocks$/i.test(link.type?.name ?? '') && !/blocked by/i.test(link.type?.inward ?? '')) continue;
    const status = other.fields?.status;
    seen.set(other.key, { key: other.key, summary: other.fields?.summary ?? '', status: status?.name ?? 'unknown', done: status?.statusCategory?.key === 'done' });
  }
  return [...seen.values()].sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
}

/**
 * @param key   the work item being decided
 * @param graph Map of work item key → blockersOf() for it; a key that was not read counts as waiting for nothing
 * @returns {{ waitsFor: object[], loop: object[] }} open blockers that hold the job, and open blockers that wait
 *          (directly or through others) for this job itself
 */
export function sequenceOf(key, graph) {
  const open = (k) => (graph.get(k) ?? []).filter((b) => !b.done);
  const leadsBack = (from) => {
    const seen = new Set();
    const stack = [from];
    while (stack.length) {
      const k = stack.pop();
      if (k === key) return true;
      if (seen.has(k)) continue;
      seen.add(k);
      for (const b of open(k)) stack.push(b.key);
    }
    return false;
  };
  const waitsFor = [];
  const loop = [];
  for (const b of open(key)) (leadsBack(b.key) ? loop : waitsFor).push(b);
  return { waitsFor, loop };
}

const short = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const named = (b) => `${b.key} (${b.status})`;
const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** The gate's answer for the sequence alone, in the shape jira:workflowValidator expects. */
export function sequenceDecision({ waitsFor = [] } = {}) {
  if (!waitsFor.length) return { result: true };
  const [first] = waitsFor;
  const more = waitsFor.length > 1 ? ` and ${waitsFor.length - 1} more` : '';
  const title = first.summary ? `: ${short(first.summary)}` : '';
  return { result: false, errorMessage: `Waits for ${named(first)}${title}${more}. Finish that work first, or remove the "is blocked by" link if it no longer applies.` };
}

/** Sentences for the panel and the agent. Empty when nothing is waited for and there is no loop. */
export function sequenceNotes(key, { waitsFor = [], loop = [] } = {}) {
  const notes = [];
  if (waitsFor.length) notes.push(`Held by sequence: ${key} waits for ${list(waitsFor.map(named))}.`);
  if (loop.length) notes.push(`${key} and ${list(loop.map((b) => b.key))} wait for each other, so that link is not enforced. Remove one of the "is blocked by" links.`);
  return notes;
}
