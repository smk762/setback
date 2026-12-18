// Clearing a block on evidence. A finding is computed from geometry and cannot be argued with, but some layers
// describe a condition a person can resolve: a zone of fire-damaged trees is blocked "until assessed". For those layers
// only (`clearable: true`), a planner may accept a field photo as evidence and clear that one finding. The
// clearance is a recorded decision: who, when, which photo. The finding stays on the job, marked cleared.
// A clearance does not survive a change of the job's shape, because the finding it answered is recomputed.
// Pure functions: no Forge imports.
import { FORMER_USER } from './personal-data.js';
import { KIND_LABEL } from './photos.js';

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
 * @param clearance        { by: { accountId }, at, evidence: { attachmentId, caption }, note }. Only the account id
 *                         is stored: the name is looked up from Jira each time it is shown (see `withNames`).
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
  const kind = clearance.evidence.kind;
  if (layer.clearKind && kind !== layer.clearKind) {
    throw new Error(`Only a photo of kind "${KIND_LABEL[layer.clearKind]}" can clear a block from "${finding.layerName}". This one is "${KIND_LABEL[kind] ?? 'Other'}".`);
  }
  if (!clearance?.by?.accountId) throw new Error('The clearance could not be signed with your account.');
  const cleared = {
    by: { accountId: String(clearance.by.accountId) },
    at: clearance.at,
    evidence: { attachmentId: String(clearance.evidence.attachmentId), caption: line(clearance.evidence.caption, 140), ...(KIND_LABEL[kind] ? { kind } : {}) },
    note: line(clearance.note, 200) || undefined,
  };
  return findings.map((f, n) => (n === i ? { ...f, cleared } : f));
}


/** The permissions Jira is asked for before a decision is recorded: saving the job, and signing it with a comment. */
export const DECISION_PERMISSIONS = ['EDIT_ISSUES', 'ADD_COMMENTS'];

/**
 * Why the user may not record a clearance or its withdrawal on `key`, from Jira's mypermissions answer, or null if
 * they may. Asked before the signing comment is posted, so a refusal leaves nothing in the work item's history.
 */
export function decisionRefusal(permissions, key) {
  if (permissions?.EDIT_ISSUES?.havePermission !== true) return `You need the Edit issues permission on ${key} to record the decision.`;
  if (permissions?.ADD_COMMENTS?.havePermission !== true) return `You need permission to comment on ${key} to record the decision.`;
  return null;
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
  const cleared = (before ?? []).filter((f) => f.cleared); // what is left at the end was dropped
  const findings = (after ?? []).map((f) => {
    // Each clearance answers one finding: two findings that look alike do not share it.
    const at = f.rule === 'block' ? cleared.findIndex((c) => same(c, f)) : -1;
    if (at < 0) return f;
    const [old] = cleared.splice(at, 1);
    // A clearance stored before names were looked up also carried the name: keep the account id only.
    const by = old.cleared.by?.former ? { former: true } : { accountId: accountIdOf(old.cleared) };
    return { ...f, cleared: { ...old.cleared, by } };
  });
  return { findings, dropped: cleared.length };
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
  const kind = layer.clearKind ? ` The photo's kind must be "${KIND_LABEL[layer.clearKind]}".` : '';
  return `A planner can clear it on evidence. Needed: ${layer.clearBy ?? 'a field photo from this work item.'}${kind} Then use "Accept as cleared" on the work item.`;
}

/**
 * What a new field photo of `kind` means for a job's open blocks, for the note shown after it is added. `ready` are
 * the clearable layers a planner can now clear on this photo; `otherKind` are clearable layers that need a photo of
 * another kind. One entry per layer, in the order the findings name them.
 * @param layersById  Map of layer id → layer
 * @returns {{ ready: { layerName: string }[], otherKind: { layerName: string, clearKind: string }[] }}
 */
export function photoClears(findings, kind, layersById) {
  const ready = new Map();
  const otherKind = new Map();
  for (const f of openBlocks(findings)) {
    const layer = layersById.get(f.layerId);
    if (!layer?.clearable) continue;
    if (!layer.clearKind || layer.clearKind === kind) ready.set(f.layerId, { layerName: f.layerName });
    else otherKind.set(f.layerId, { layerName: f.layerName, clearKind: layer.clearKind });
  }
  return { ready: [...ready.values()], otherKind: [...otherKind.values()] };
}

/** The account that signed a clearance, in the app's record ({ by: { accountId } }) or the property ({ accountId }). */
export const accountIdOf = (cleared) => String(cleared?.by?.accountId ?? cleared?.accountId ?? '');

/** The account ids that signed the clearances among these findings, without repeats. */
export const signerIds = (findings) => [...new Set((findings ?? []).map((f) => f.cleared && accountIdOf(f.cleared)).filter(Boolean))];

/**
 * Findings with each clearance's signer named for display: `by` becomes { accountId, name }. `names` maps account
 * id to the display name Jira gives now. A clearance saved before names were looked up kept the name it had then;
 * that is used only if Jira gives none.
 */
export const withNames = (findings, names) => (findings ?? []).map((f) => {
  if (!f.cleared) return f;
  const accountId = accountIdOf(f.cleared);
  // An account Atlassian reported as closed was erased (personal-data.js): the clearance stays, unnamed.
  if (f.cleared.by?.former || f.cleared.former) return { ...f, cleared: { ...f.cleared, by: { former: true, name: FORMER_USER } } };
  const kept = typeof f.cleared.by === 'string' ? f.cleared.by : f.cleared.by?.name;
  return { ...f, cleared: { ...f.cleared, by: { accountId, name: names.get(accountId) ?? kept ?? 'a Jira user' } } };
});

/** One line for a cleared finding: who, when and on what. `when` formats the time for the reader. */
export const clearanceLine = (cleared, when = (iso) => iso) =>
  `Cleared by ${cleared.by?.name ?? 'a planner'}, ${when(cleared.at)}, on the ${KIND_LABEL[cleared.evidence?.kind] ? `${KIND_LABEL[cleared.evidence.kind]} ` : ''}photo "${cleared.evidence?.caption ?? ''}"${cleared.note ? `. ${cleared.note}` : ''}`;
