// Site-wide layer styles, set in the legend by a Jira administrator: each layer's row gets its colour, outline,
// width and fill. The settings are saved for the whole site, then the page reloads so the map and legend are drawn
// with them. Rows with no style of their own (job statuses, job labels, field photos) keep blank cells.
const LINE_NAMES = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted', dashdot: 'Dash-dot' };
const FILL_NAMES = {
  solid: 'Tint', none: 'No fill', diagonal: 'Diagonal lines', backdiagonal: 'Back-diagonal lines', cross: 'Cross-hatch',
  horizontal: 'Horizontal lines', vertical: 'Vertical lines', dots: 'Dots',
};
const COLUMNS = ['Colour', 'Outline', 'Width', 'Fill'];
const el = (tag, props = {}, children = []) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...[].concat(children));
  return node;
};
const pick = (names, value, label) => {
  const select = el('select', { ariaLabel: label });
  for (const [v, text] of Object.entries(names)) select.append(el('option', { value: v, textContent: text }));
  select.value = value;
  return select;
};

// rows: the legend's layer rows, { row, layers, mark }; layers that share a name share a row and are styled together.
export function setupStyles({ api, settings, rows, swatchOf, selectTab }) {
  const table = document.getElementById('legend-table');
  const msg = document.getElementById('styles-msg');
  const save = document.getElementById('styles-save');
  const reset = document.getElementById('styles-reset');
  const cancel = document.getElementById('styles-cancel');
  const layerCount = rows.reduce((n, r) => n + r.layers.length, 0);

  // The style columns: a heading each, and a cell in every entry's row.
  table.tHead.rows[0].append(...COLUMNS.map((text) => el('th', { scope: 'col', className: 'style-col', textContent: text })));
  for (const th of table.querySelectorAll('tr.group th')) th.colSpan = 3 + COLUMNS.length;
  const cells = new Map();
  for (const tr of table.querySelectorAll('tr.key')) {
    const tds = COLUMNS.map(() => el('td', { className: 'style-col' }));
    tr.append(...tds);
    cells.set(tr, tds);
  }
  document.getElementById('legend').classList.add('can-style');

  // One working copy per layer; nothing changes on the map until it is saved.
  let draft = {};
  let wantDefaults = false;
  const say = (text, bad = false) => {
    msg.textContent = text;
    msg.className = bad ? 'bad' : 'muted';
  };
  const changed = (yes) => {
    save.disabled = !yes;
    cancel.disabled = !yes;
  };

  function render(source) {
    draft = Object.fromEntries(rows.flatMap((r) => r.layers).map((l) => [l.id, { ...source(l) }]));
    for (const { row, layers, mark } of rows) {
      const lead = layers[0];
      const style = { ...draft[lead.id] };
      const name = lead.name;
      const redraw = () => mark.replaceChildren(swatchOf({ ...lead, style }));
      // An edit applies to every layer in the row, and only the property that was changed.
      const set = (patch) => {
        Object.assign(style, patch);
        for (const l of layers) Object.assign(draft[l.id], patch);
        redraw();
        wantDefaults = false;
        changed(true);
        say('Not saved yet.');
      };
      const color = el('input', { type: 'color', value: style.color, ariaLabel: `Colour for ${name}` });
      const line = pick(LINE_NAMES, style.line, `Outline for ${name}`);
      const weight = el('input', { type: 'number', min: 0.5, max: 6, step: 0.5, value: style.weight, ariaLabel: `Outline width for ${name}` });
      const fill = pick(FILL_NAMES, style.pattern, `Fill for ${name}`);
      color.addEventListener('input', () => set({ color: color.value }));
      line.addEventListener('change', () => set({ line: line.value }));
      weight.addEventListener('input', () => set({ weight: Number(weight.value) }));
      fill.addEventListener('change', () => set({ pattern: fill.value }));
      cells.get(row).forEach((td, i) => td.replaceChildren([color, line, weight, fill][i]));
      redraw();
    }
  }

  async function send(styles) {
    for (const b of [save, reset, cancel]) b.disabled = true;
    save.classList.add('busy');
    say('Saving…');
    try {
      await api('saveStyles', { styles });
      say('Saved. Reloading the map…');
      selectTab('legend-toggle'); // the reloaded page opens on the legend, drawn in the new styles
      location.reload();
    } catch (e) {
      say(`Not saved: ${e?.message ?? e}`, true);
      for (const b of [save, reset, cancel]) b.disabled = false;
      save.classList.remove('busy');
    }
  }

  // The controls start from the styles in use, and Cancel goes back to them.
  const fresh = () => {
    render((layer) => layer.style);
    wantDefaults = false;
    changed(false);
    say(settings.custom.length ? `${settings.custom.length} of ${layerCount} layers use site settings.` : 'Every layer uses its default style.');
  };
  save.addEventListener('click', () => {
    if (wantDefaults) return send(null); // null clears the site settings
    return send(Object.fromEntries(Object.entries(draft).map(([id, s]) => [id, { color: s.color, weight: s.weight, line: s.line, pattern: s.pattern }])));
  });
  // "Defaults" fills the controls with the built-in styles; they apply once saved, like any other change.
  reset.addEventListener('click', () => {
    render((layer) => settings.defaults[layer.id] ?? layer.style);
    wantDefaults = true;
    changed(true);
    say('Default styles are shown. Save to apply them for everyone.');
  });
  cancel.addEventListener('click', fresh);
  fresh();
}
