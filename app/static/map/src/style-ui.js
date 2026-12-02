// Site-wide layer styles: a dialog where a Jira administrator sets each layer's colour, outline and fill.
// The settings are saved for the whole site, then the page reloads so the map and legend are drawn with them.
const LINE_NAMES = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted', dashdot: 'Dash-dot' };
const FILL_NAMES = {
  solid: 'Tint', none: 'No fill', diagonal: 'Diagonal lines', backdiagonal: 'Back-diagonal lines', cross: 'Cross-hatch',
  horizontal: 'Horizontal lines', vertical: 'Vertical lines', dots: 'Dots',
};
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

export function setupStyles({ api, layers, settings, swatchFor }) {
  const dialog = document.getElementById('styles');
  const open = document.getElementById('styles-open');
  const rows = document.getElementById('styles-rows');
  const msg = document.getElementById('styles-msg');
  const save = document.getElementById('styles-save');
  const reset = document.getElementById('styles-reset');
  const buttons = [save, reset, document.getElementById('styles-cancel'), document.getElementById('styles-close')];
  open.hidden = false;

  // One working copy per layer; nothing changes on the map until it is saved.
  let draft = {};
  const say = (text, bad = false) => {
    msg.textContent = text;
    msg.className = bad ? 'bad' : 'muted';
  };
  const show = (on) => {
    dialog.hidden = !on;
    if (!on) open.focus();
  };

  function render(source) {
    draft = Object.fromEntries(layers.map((l) => [l.id, { ...source(l) }]));
    rows.replaceChildren(...layers.map((layer) => {
      const style = draft[layer.id];
      const preview = el('td');
      const redraw = () => preview.replaceChildren(swatchFor(style));
      const color = el('input', { type: 'color', value: style.color, ariaLabel: `Colour for ${layer.name}` });
      const line = pick(LINE_NAMES, style.line, `Outline for ${layer.name}`);
      const weight = el('input', { type: 'number', min: 0.5, max: 6, step: 0.5, value: style.weight, ariaLabel: `Outline width for ${layer.name}` });
      const fill = pick(FILL_NAMES, style.pattern, `Fill for ${layer.name}`);
      color.addEventListener('input', () => { style.color = color.value; redraw(); });
      line.addEventListener('change', () => { style.line = line.value; redraw(); });
      weight.addEventListener('input', () => { style.weight = Number(weight.value); redraw(); });
      fill.addEventListener('change', () => { style.pattern = fill.value; redraw(); });
      redraw();
      return el('tr', {}, [preview, el('td', { textContent: layer.name }), el('td', {}, color), el('td', {}, line), el('td', {}, weight), el('td', {}, fill)]);
    }));
  }

  async function send(styles, button) {
    for (const b of buttons) b.disabled = true;
    button.classList.add('busy');
    say('Saving…');
    try {
      await api('saveStyles', { styles });
      say('Saved. Reloading the map…');
      location.reload();
    } catch (e) {
      say(`Not saved: ${e?.message ?? e}`, true);
      for (const b of buttons) b.disabled = false;
      button.classList.remove('busy');
    }
  }

  open.addEventListener('click', () => {
    say(settings.custom.length ? `${settings.custom.length} of ${layers.length} layers use site settings.` : 'Every layer uses its default style.');
    render((layer) => layer.style);
    show(true);
  });
  save.addEventListener('click', () => {
    const styles = Object.fromEntries(Object.entries(draft).map(([id, s]) => [id, { color: s.color, weight: s.weight, line: s.line, pattern: s.pattern }]));
    send(styles, save);
  });
  // "Defaults" fills the form with the built-in styles; they apply once saved, like any other change.
  let wantDefaults = false;
  reset.addEventListener('click', () => {
    render((layer) => settings.defaults[layer.id] ?? layer.style);
    wantDefaults = true;
    say('Default styles are shown. Save to apply them for everyone.');
  });
  rows.addEventListener('input', () => { wantDefaults = false; });
  save.addEventListener('click', (e) => {
    if (!wantDefaults) return;
    e.stopImmediatePropagation();
    send(null, save); // null clears the site settings
  }, true);
  document.getElementById('styles-cancel').addEventListener('click', () => show(false));
  document.getElementById('styles-close').addEventListener('click', () => show(false));
  dialog.addEventListener('click', (e) => { if (e.target === dialog) show(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dialog.hidden && !save.disabled) show(false); });
}
