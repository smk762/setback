// Personal data reporting. The app keeps Atlassian account ids, and nothing else about people: who cleared a block
// (job records) and who added a field photo (photo records). Atlassian asks apps that keep them to report them
// once a cycle (7 days) and to erase the ones it reports as closed. An erased id becomes { former: true }, so the
// photo or clearance stays and is shown as by "a former user".
// Pure functions: no Forge imports.

export const FORMER_USER = 'a former user';
export const JOB_PREFIX = 'job:';
export const PHOTOS_PREFIX = 'photos:';

const reportable = (id) => typeof id === 'string' && id !== '' && id !== 'unknown';
const isTime = (t) => typeof t === 'string' && !Number.isNaN(Date.parse(t));

/**
 * The accounts to report, from stored entries [{ key, value }]: each account id once, with the time of its latest
 * record as `updatedAt` (RFC 3339). `now` stands in for a record without a usable time.
 */
export function accountsOf(entries, now = new Date().toISOString()) {
  const latest = new Map();
  const add = (id, at) => {
    if (!reportable(id)) return;
    const t = isTime(at) ? new Date(at).toISOString() : now;
    if (!latest.has(id) || latest.get(id) < t) latest.set(id, t);
  };
  for (const { key, value } of entries ?? []) {
    if (key.startsWith(JOB_PREFIX)) for (const f of value?.findings ?? []) add(f.cleared?.by?.accountId, f.cleared?.at);
    else if (key.startsWith(PHOTOS_PREFIX)) for (const p of value?.items ?? []) add(p.addedBy?.accountId, p.addedAt);
  }
  return [...latest].map(([accountId, updatedAt]) => ({ accountId, updatedAt }));
}

/** A job record with every clearance by a closed account made anonymous, or null if none was. */
export function forgetInJob(record, closed) {
  let changed = false;
  const findings = (record?.findings ?? []).map((f) => {
    if (!f.cleared || !closed.has(f.cleared.by?.accountId)) return f;
    changed = true;
    return { ...f, cleared: { ...f.cleared, by: { former: true } } };
  });
  return changed ? { ...record, findings } : null;
}

/** A project's photo list with every photo added by a closed account made anonymous, or null if none was. */
export function forgetInPhotos(value, closed) {
  let changed = false;
  const items = (value?.items ?? []).map((p) => {
    if (!closed.has(p.addedBy?.accountId)) return p;
    changed = true;
    return { ...p, addedBy: { former: true } };
  });
  return changed ? { ...value, items } : null;
}
