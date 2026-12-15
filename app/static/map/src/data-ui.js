// Map data: a dialog where a Jira administrator adds layers to the site, either from the catalogue of checked
// public datasets (fetched for the area on the map) or by uploading a GeoJSON file, and removes them again.
// The map is redrawn, by reloading the page, when the dialog closes after a change.
const PIECE_BYTES = 150_000; // features sent per call
const el = (tag, props = {}, children = []) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...[].concat(children));
  return node;
};
const RULES = { block: 'Blocks dispatch', warn: 'Warns', info: 'Notes' };
const what = (l) => (l.restricted ? 'Checked, not shown' : l.context ? 'Shown only' : `${RULES[l.rule] ?? l.rule}${l.bufferM ? ` within ${l.bufferM} m` : ''}`);

export function setupMapData({ api, data, getView }) {
  const dialog = document.getElementById('data');
  const open = document.getElementById('data-open');
  const msg = document.getElementById('data-msg');
  const layersBody = document.getElementById('data-layers');
  const catalogueBody = document.getElementById('data-catalogue');
  const form = {
    file: document.getElementById('up-file'), name: document.getElementById('up-name'), rule: document.getElementById('up-rule'),
    buffer: document.getElementById('up-buffer'), nameField: document.getElementById('up-namefield'), source: document.getElementById('up-source'),
    credit: document.getElementById('up-credit'), restricted: document.getElementById('up-restricted'), licence: document.getElementById('up-licence'),
    send: document.getElementById('up-send'),
  };
  open.hidden = false;
  let changed = false;
  let working = false;
  let parsed = null; // features of the chosen file

  // Each part of the dialog reports beside its own buttons, so the result is in view where the click was:
  // the catalogue at the top, the upload under its button, the layer list above Done.
  const lines = { catalogue: msg, upload: document.getElementById('up-msg'), layers: document.getElementById('layers-msg') };
  const say = (text, bad = false, where = 'catalogue') => {
    for (const [name, line] of Object.entries(lines)) {
      line.textContent = name === where ? text : '';
      line.className = bad ? 'bad' : 'muted';
    }
  };
  const show = (on) => {
    if (working) return;
    dialog.hidden = !on;
    if (!on && changed) {
      // The layers are different now, so the saved jobs are checked again once the page is back.
      try { sessionStorage.setItem('geo-recheck', '1'); } catch { /* the Re-check jobs button does the same */ }
      location.reload(); // draw the map and legend with the new set of layers
    }
    else if (!on) open.focus();
  };
  // One request at a time: every button in the dialog is off while one runs.
  async function run(button, task, where) {
    working = true;
    button.classList.add('busy');
    for (const b of dialog.querySelectorAll('button, input, select')) b.disabled = true;
    try {
      await task();
      changed = true;
      data = await api('getMapData');
      render();
    } catch (e) {
      say(e?.message ?? String(e), true, where);
    } finally {
      working = false;
      button.classList.remove('busy');
      for (const b of dialog.querySelectorAll('button, input, select')) b.disabled = false;
    }
  }

  function render() {
    const added = new Map(data.layers.map((l) => [l.catalogueId, l]));
    layersBody.replaceChildren(
      ...data.layers.map((l) => {
        const remove = el('button', { type: 'button', textContent: 'Remove' });
        remove.addEventListener('click', () => run(remove, async () => {
          await api('removeSiteLayer', { id: l.id });
          say(`Removed "${l.name}". Saved jobs are checked again against the new layers when this dialog closes.`, false, 'layers');
        }, 'layers'));
        const origin = l.origin === 'catalogue' ? `Catalogue, fetched ${l.fetchedOn}` : 'Uploaded';
        return el('tr', {}, [el('td', { textContent: l.name }), el('td', { textContent: String(l.featureCount) }), el('td', { textContent: what(l) }),
          el('td', {}, [el('div', { textContent: origin }), el('div', { className: 'muted', textContent: l.attribution })]), el('td', {}, remove)]);
      }),
      ...data.bundled.map((l) => el('tr', { className: 'muted' }, [el('td', { textContent: l.name }), el('td', { textContent: String(l.featureCount) }), el('td', { textContent: '' }),
        el('td', { textContent: `Built into the app · ${l.source}` }), el('td')])),
    );
    catalogueBody.replaceChildren(...data.catalogue.map((c) => {
      const have = added.get(c.id);
      const add = el('button', { type: 'button', textContent: have ? 'Fetch again for this view' : 'Add for this map view' });
      add.addEventListener('click', () => run(add, async () => {
        say(`Fetching ${c.name} for the area on the map…`);
        const { layer, skipped } = await api('addCatalogueLayer', { id: c.id, bbox: getView() });
        say(`Added "${layer.name}": ${layer.featureCount} features for the area on the map.${skipped ? ` ${skipped} could not be read and were left out.` : ''} Close this dialog to see it.`);
      }, 'catalogue'));
      return el('tr', {}, [
        el('td', {}, [el('strong', { textContent: c.name }), el('div', { className: 'muted', textContent: c.about })]),
        el('td', {}, [el('div', { textContent: `${c.licence} · ${c.attribution}` }), have ? el('div', { className: 'muted', textContent: `On this site: ${have.featureCount} features, fetched ${have.fetchedOn}` }) : '']),
        el('td', {}, add),
      ]);
    }));
  }

  // Reading the file fills in the name and the list of attributes a feature's name can come from.
  form.file.addEventListener('change', async () => {
    parsed = null;
    form.nameField.replaceChildren(el('option', { value: '', textContent: 'Choose automatically' }));
    const file = form.file.files[0];
    if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      const features = json?.type === 'FeatureCollection' ? json.features : json?.type === 'Feature' ? [json] : null;
      if (!Array.isArray(features) || !features.length) throw new Error('not a FeatureCollection');
      parsed = features;
      const keys = [...new Set(features.slice(0, 200).flatMap((f) => Object.keys(f?.properties ?? {})))].slice(0, 40);
      for (const k of keys) form.nameField.append(el('option', { value: k, textContent: k }));
      form.name.value ||= file.name.replace(/\.(geo)?json$/i, '').replace(/[_-]+/g, ' ');
      say(`${features.length} features read from ${file.name}.`, false, 'upload');
    } catch {
      say('That file is not GeoJSON with a FeatureCollection. Export the layer as GeoJSON (EPSG:4326 or EPSG:7844) and try again.', true, 'upload');
    }
  });

  form.send.addEventListener('click', () => {
    if (!parsed) return say('Choose a GeoJSON file first.', true, 'upload');
    const rule = form.rule.value;
    const layer = {
      name: form.name.value, rule: rule === 'context' ? 'info' : rule, context: rule === 'context', bufferM: Number(form.buffer.value) || 0,
      source: form.source.value, attribution: form.credit.value, restricted: form.restricted.checked, licenceConfirmed: form.licence.checked,
    };
    // Split by size so each call stays small.
    const pieces = [[]];
    let size = 0;
    for (const feature of parsed) {
      const b = JSON.stringify(feature).length;
      if (size + b > PIECE_BYTES && pieces.at(-1).length) { pieces.push([]); size = 0; }
      pieces.at(-1).push(feature);
      size += b;
    }
    run(form.send, async () => {
      const { uploadId } = await api('uploadLayer', { step: 'start', layer });
      for (let n = 0; n < pieces.length; n++) {
        form.send.textContent = `Uploading… ${n + 1} / ${pieces.length}`;
        await api('uploadLayer', { step: 'piece', uploadId, features: pieces[n], nameField: form.nameField.value });
      }
      const { layer: stored } = await api('uploadLayer', { step: 'finish', uploadId });
      say(`Upload complete: "${stored.name}" added with ${stored.featureCount} feature${stored.featureCount === 1 ? '' : 's'}. Close this dialog to see it on the map.`, false, 'upload');
      form.file.value = '';
      form.name.value = '';
      parsed = null;
    }, 'upload').finally(() => { form.send.textContent = 'Upload layer'; });
  });

  open.addEventListener('click', () => {
    say(`${data.layers.length} of ${data.limits.layers} added layers in use. A layer can hold up to ${data.limits.features} features.`);
    render();
    show(true);
  });
  document.getElementById('data-close').addEventListener('click', () => show(false));
  document.getElementById('data-done').addEventListener('click', () => show(false));
  dialog.addEventListener('click', (e) => { if (e.target === dialog) show(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dialog.hidden) show(false); });
}
