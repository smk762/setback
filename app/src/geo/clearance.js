// Clearing a block on evidence. A finding is computed from geometry and cannot be argued with, but some layers
// describe a condition a person can resolve: a zone of fire-damaged trees is blocked "until assessed". For those layers
// only (`clearable: true`), a planner may accept a field photo as evidence and clear that one finding. The
// clearance is a recorded decision: who, when, which photo. The finding stays on the job, marked cleared.
// A clearance does not survive a change of the job's shape, because the finding it answered is recomputed.
// Pure functions: no Forge imports.

const same = (f, ref) => f.layerId === ref?.layerId && (f.featureName ?? null) === (ref?.featureName ?? null) && (f.part ?? null) === (ref?.part ?? null);
const line = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Blocking findings that have not been cleared: these are what hold a job. */
export const openBlocks = (findings) => (findings ?? []).filter((f) => f.rule === 'block' && !f.cleared);
export const clearedCount = (findings) => (findings ?? []).filter((f) => f.cleared).length;

/** The part of a finding that identifies it within a job. */
export const findingRef = (f) => ({ layerId: f.layerId, featureName: f.featureName ?? null, part: f.part ?? null });

/**
 * Clear one finding. Returns a new findings array; throws an Error with a message fit to show the user.
 * @param ref              { layerId, featureName, part } from an untrusted caller
 * @param clearance        { by: { accountId, name }, at, evidence: { attachmentId, caption }, note }
 * @param clearableLayers  Map of layer id → layer, for the layers this site checks against
 */
export function clearFinding(findings, ref, clearance, clearableLayers) {
  const i = (findings ?? []).findIndex((f) => same(f, ref));
  if (i < 0) throw new Error('That finding is not on this job any more. Reload and look again.');
  const finding = findings[i];
  if (finding.rule !== 'block') throw new Error('Only a blocking finding needs clearing.');
  if (finding.cleared) throw new Error('That finding has already been cleared.');
  const layer = clearableLayers.get(finding.layerId);
  if (!layer?.clearable) throw new Error(`A block from "${finding.layerName}" cannot be cleared here. Change the job area, or the layer itself.`);
  if (!/^\d{1,18}$/.test(String(clearance?.evidence?.attachmentId ?? ''))) throw new Error('Choose the field photo that is the evidence.');
  if (!clearance?.by?.name) throw new Error('The clearance could not be signed with your name.');
  const cleared = {
    by: { accountId: String(clearance.by.accountId ?? ''), name: line(clearance.by.name, 80) },
    at: clearance.at,
    evidence: { attachmentId: String(clearance.evidence.attachmentId), caption: line(clearance.evidence.caption, 140) },
    note: line(clearance.note, 200) || undefined,
  };
  return findings.map((f, n) => (n === i ? { ...f, cleared } : f));
}

/** Withdraw a clearance: the finding blocks again. Returns a new findings array. */
export function unclearFinding(findings, ref) {
  const i = (findings ?? []).findIndex((f) => same(f, ref) && f.cleared);
  if (i < 0) throw new Error('That finding has no clearance to withdraw.');
  return findings.map((f, n) => {
    if (n !== i) return f;
    const { cleared, ...rest } = f;
    return rest;
  });
}

/**
 * Carry clearances across a re-check of the same shape: a new finding keeps the clearance of the old finding
 * with the same layer, feature and part. A clearance whose finding is gone, or no longer blocks, is dropped.
 * @returns {{ findings: object[], dropped: number }}
 */
export function carryClearances(before, after) {
  const cleared = (before ?? []).filter((f) => f.cleared);
  let kept = 0;
  const findings = (after ?? []).map((f) => {
    const old = f.rule === 'block' ? cleared.find((c) => same(c, f)) : null;
    if (!old) return f;
    kept += 1;
    return { ...f, cleared: old.cleared };
  });
  return { findings, dropped: cleared.length - kept };
}

// A value written with its keys in a fixed order, so two records compare equal whatever order storage returned
// their keys in. A key with no value counts the same as a missing key.
const canonical = (v) => (Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] != null).map((k) => [k, canonical(v[k])]))
  : v);

/**
 * Whether two lists of findings say the same thing, leaving clearances aside. Key order does not count: a record
 * read back from storage may have its keys in another order than the one it was written with.
 */
export function sameFindings(a, b) {
  const plain = (list) => JSON.stringify(canonical((list ?? []).map(({ cleared, ...f }) => f)));
  return plain(a) === plain(b);
}

/**
 * What would release one open block, in words for a person or the agent. Null for a finding that holds nothing.
 * @param layer  the layer the finding came from, if it is still on this site
 */
export function howToClear(finding, layer) {
  if (finding?.rule !== 'block' || finding.cleared) return null;
  if (!layer?.clearable) return 'Cannot be cleared in the app. Change the job area so it no longer meets this feature, or wait for the layer to change.';
  return `A planner can clear it on evidence. Needed: ${layer.clearBy ?? 'a field photo from this work item.'} Then use "Accept as cleared" on the work item.`;
}

/** One line for a cleared finding: who, when and on what. `when` formats the time for the reader. */
export const clearanceLine = (cleared, when = (iso) => iso) =>
  `Cleared by ${cleared.by?.name ?? 'a planner'}, ${when(cleared.at)}, on the photo "${cleared.evidence?.caption ?? ''}"${cleared.note ? `. ${cleared.note}` : ''}`;
