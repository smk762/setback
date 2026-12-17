// The register import on the project page: a dialog to choose the file, then a review under the map of what
// each row becomes and where it goes, then the work items are created. The exercise skips the review: its rows
// all have their suggested places, so one click creates the work items. The server parses the file; this only shows the result and collects choices.
import exerciseCsv from '../../../demo/exercise-register.csv?raw'; // the scenario exercise, bundled so anyone can try the app with no files

const EXERCISE_FILE = 'exercise-register.csv';
const el = (tag, props = {}, children = []) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...[].concat(children));
  return node;
};
const fmtDate = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function setupImport({ api, onImported }) {
  const dialog = document.getElementById('import');
  const open = document.getElementById('reg-open');
  const formMsg = document.getElementById('reg-form-msg');
  const file = document.getElementById('reg-file');
  const date = document.getElementById('reg-date');
  const asap = document.getElementById('reg-asap');
  const read = document.getElementById('reg-read');
  const msg = document.getElementById('reg-msg');
  const review = document.getElementById('reg-review');
  const body = document.getElementById('reg-rows');
  const create = document.getElementById('reg-create');
  const cancel = document.getElementById('reg-cancel');
  const tally = document.getElementById('reg-tally');
  const exercise = document.getElementById('exercise-load'); // in the bar, while the project has no jobs
  const exerciseInForm = document.getElementById('exercise-load-form'); // in the dialog, always
  open.hidden = false;
  const show = (on) => {
    dialog.hidden = !on;
    if (on) file.focus();
    else open.focus();
  };
  open.addEventListener('click', () => { say(''); show(true); });
  document.getElementById('reg-close').addEventListener('click', () => show(false));
  document.getElementById('reg-form-cancel').addEventListener('click', () => show(false));
  dialog.addEventListener('click', (e) => { if (e.target === dialog) show(false); }); // the dimmed surround
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dialog.hidden && !read.classList.contains('busy')) show(false); });
  date.value ||= new Date().toISOString().slice(0, 10);

  let csv = '';
  let fileName = '';
  let preview = null;
  const say = (text, bad = false) => {
    // Shown in the bar above the map, and in the dialog while it is open.
    for (const line of [msg, formMsg]) {
      line.textContent = text;
      line.className = bad ? 'bad' : 'muted';
    }
  };
  // While a request runs: a spinner on its button, and every control that could start another one is off.
  const busy = (button, on) => {
    button.classList.toggle('busy', on);
    for (const control of [open, exercise, exerciseInForm, read, create, cancel, file, date, asap, ...body.querySelectorAll('select')]) control.disabled = on;
  };
  const request = () => ({ csv, fileName, assessmentDate: date.value, asapDays: Number(asap.value) });
  const choices = () => Object.fromEntries([...body.querySelectorAll('select')].map((s) => [s.dataset.ref, s.value || null]));

  function updateTally() {
    const placed = Object.values(choices()).filter(Boolean).length;
    const total = preview.items.length;
    tally.className = 'muted';
    tally.textContent = `${plural(total, 'work item')}: ${placed} with a location, ${total - placed} to place later.`;
    create.textContent = `Create ${plural(total, 'work item')}`;
  }

  // The place a row gets unless someone picks another: its exact or likely name match, or none.
  const suggested = (item) => item.candidates.find((c) => c.confidence === 'exact' || c.confidence === 'likely');
  function locationSelect(item) {
    const best = suggested(item);
    const select = el('select', { ariaLabel: `Location for ${item.ref}` });
    select.dataset.ref = item.ref;
    select.append(el('option', { value: '', textContent: 'Place later' }));
    if (item.candidates.length) {
      const group = el('optgroup', { label: 'Suggested by name' });
      for (const c of item.candidates) group.append(el('option', { value: c.assetId, textContent: `${c.name} (${c.confidence})` }));
      select.append(group);
    }
    const named = new Set(item.candidates.map((c) => c.assetId));
    const rest = el('optgroup', { label: 'All assets' });
    for (const a of preview.assets) if (!named.has(a.id)) rest.append(el('option', { value: a.id, textContent: a.name }));
    select.append(rest);
    select.value = best?.assetId ?? '';
    select.addEventListener('change', updateTally);
    return select;
  }

  function render() {
    body.replaceChildren(
      ...preview.items.map((item) =>
        el('tr', {}, [
          el('td', { textContent: item.ref }),
          el('td', {}, el('span', { className: `risk ${String(item.risk).toLowerCase()}`, textContent: item.risk ?? '?' })),
          el('td', { textContent: fmtDate(item.dueDate) }),
          el('td', {}, [
            el('strong', { textContent: item.asset }),
            el('div', { className: 'muted', textContent: item.treatment }),
            ...item.warnings.filter((w) => !/^No asset/.test(w)).map((w) => el('div', { className: 'bad', textContent: w })),
          ]),
          el('td', {}, locationSelect(item)),
          el('td', { textContent: item.waitsFor.join(', ') || '–' }),
        ]),
      ),
    );
    review.hidden = false;
    updateTally();
  }

  async function readRegister(button, name, text) {
    review.hidden = true;
    say('Reading…');
    busy(button, true);
    try {
      csv = await text();
      fileName = name;
      preview = await api('previewRegister', request());
      if (preview.problems.length) return say(preview.problems.join(' '), true);
      const count = (risk) => preview.items.filter((i) => i.risk === risk).length;
      say(`${plural(preview.items.length, 'treatment')} read: ${count('Extreme')} extreme, ${count('High')} high, ${count('Medium')} medium, ${count('Low')} low. Check each location, then create the work items.`);
      render();
      show(false);
    } catch (e) {
      say(e?.message ?? String(e), true);
    } finally {
      busy(button, false);
    }
  }
  read.addEventListener('click', () => {
    const picked = file.files[0];
    if (!picked) {
      review.hidden = true;
      return say('Choose a register file first.', true);
    }
    readRegister(read, picked.name, () => picked.text());
  });
  // The exercise is created straight away, each row at its suggested place. The count shows on the bar's
  // "Load the exercise" button from the click on, so it is in view while the work items are made.
  for (const button of [exercise, exerciseInForm]) button.addEventListener('click', async () => {
    show(false);
    review.hidden = true;
    // Shown while it works, for the count. Afterwards the jobs list decides (it is hidden once the project has
    // jobs); if nothing was created, it goes back to how it was.
    const wasHidden = exercise.hidden;
    let refreshed = false;
    exercise.hidden = false;
    busy(exercise, true);
    exercise.textContent = 'Reading…';
    say('Reading the exercise…');
    try {
      csv = exerciseCsv;
      fileName = EXERCISE_FILE;
      preview = await api('previewRegister', request());
      if (preview.problems.length) return say(preview.problems.join(' '), true);
      const picked = Object.fromEntries(preview.items.map((item) => [item.ref, suggested(item)?.assetId ?? null]));
      refreshed = await createAll(exercise, picked);
    } catch (e) {
      say(e?.message ?? String(e), true);
    } finally {
      busy(exercise, false);
      exercise.textContent = 'Load the exercise';
      if (!refreshed) exercise.hidden = wasHidden;
    }
  });

  // Back out of a review: nothing has been created at this point.
  cancel.addEventListener('click', () => {
    review.hidden = true;
    preview = null;
    file.value = '';
    say('Import cancelled. Nothing was created.');
  });

  create.addEventListener('click', async () => {
    busy(create, true);
    try {
      await createAll(create, choices());
    } finally {
      busy(create, false);
      if (preview) create.textContent = `Create ${plural(preview.items.length, 'work item')}`;
    }
  });

  // Create the work items for the rows read, each at the place picked for it. The count shows on the button that
  // started it. Errors are reported here; the caller only turns its button back on. Returns true once the jobs
  // list has been reloaded after anything was created.
  async function createAll(button, picked) {
    const total = preview.items.length;
    const reviewing = !review.hidden;
    // The count shows on the button and in the line above the map, which is in view when the table is long.
    const progress = (done) => {
      button.textContent = `Creating… ${done} / ${total}`;
      say(`Creating work items… ${done} / ${total}`);
    };
    tally.textContent = 'Creating the work items and checking each location. Keep this page open until it finishes.';
    progress(0);
    if (!reviewing) say(`Creating the ${plural(total, 'work item')} of the exercise… 0 / ${total}. Keep this page open until it finishes.`);
    // Sent a few rows at a time so the button can count up, each call well inside Forge's time limit for a
    // resolver: one bulk create of at most this many work items. The links go on last, once every key is known.
    const BATCH = 5;
    const result = { created: [], failed: [], links: 0, linksFailed: 0, workType: '' };
    try {
      for (let start = 0; start < total; start += BATCH) {
        const part = await api('importRegister', { ...request(), choices: picked, start, count: BATCH });
        if (part.alreadyImported) {
          say(`This file has already been imported: ${plural(part.count, 'work item')} carry its label (${part.label}). Nothing was created.`, true);
          review.hidden = true;
          return false;
        }
        result.created.push(...part.created);
        result.failed.push(...part.failed);
        result.workType = part.workType;
        result.leftOut = part.leftOut;
        progress(Math.min(start + BATCH, total));
      }
      button.textContent = 'Adding links…';
      const keys = Object.fromEntries(result.created.map((c) => [c.ref, c.key]));
      Object.assign(result, await api('linkRegister', { ...request(), keys }).catch(() => ({ links: 0, linksFailed: -1 })));
      const made = result.created;
      const by = (status) => made.filter((c) => c.status === status).length;
      const parts = [
        `Created ${plural(made.length, 'work item')}${made.length ? ` (${made[0].key} to ${made.at(-1).key})` : ''} as ${result.workType}.`,
        `${made.filter((c) => c.placed).length} are on the map: ${by('blocked')} blocked, ${by('warn')} with warnings, ${by('clear')} clear.`,
        `${made.filter((c) => !c.placed).length} still need a location.`,
        `${plural(result.links, 'link')} added for work that waits on other work.`,
      ];
      if (result.leftOut?.length) parts.push(`This project's ${result.workType} has no ${result.leftOut.join(' or ')} field, so that was left out.`);
      if (result.failed.length) parts.push(`${plural(result.failed.length, 'row')} failed: ${result.failed.map((f) => `${f.ref} (${f.message})`).join('; ')}.`);
      if (result.linksFailed > 0) parts.push(`${plural(result.linksFailed, 'link')} could not be added.`);
      if (result.linksFailed < 0) parts.push('The links between work items could not be added.');
      say(parts.join(' '), result.failed.length > 0);
      review.hidden = true;
      // Everything was created by now: a failed reload is reported as that, not as a stopped import.
      try {
        await onImported();
      } catch (e) {
        say(`${parts.join(' ')} The jobs list could not be reloaded (${e?.message ?? e}). Reload the page to see them.`, true);
        return false;
      }
      return true;
    } catch (e) {
      // The review stays open, so the reason is shown beside the button as well as at the top.
      const made = result.created.length;
      const text = made
        ? `Stopped after ${plural(made, 'work item')} (${result.created[0].key} to ${result.created.at(-1).key}): ${e?.message ?? e}. The rest were not created, and this file now counts as imported.`
        : `Not created: ${e?.message ?? e}`;
      say(text, true);
      if (reviewing) {
        updateTally();
        tally.className = 'bad';
        tally.textContent = text;
      }
      return made > 0 && onImported().then(() => true, () => false);
    }
  }
}
