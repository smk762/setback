// Field photos in the page: loading a picture for the info dialog, adding a photo from a work item, and
// exporting the photo layer as GeoJSON.
// In Jira the picture is uploaded to the work item, and read back, as the signed-in user through the Forge
// bridge. Local runs keep small copies in localStorage so the same screens can be exercised.
import sampleUrl from '../../../demo/exercise-photo-tree.jpg?url'; // our own photo with an exercise GPS tag, for trying the app with no photo to hand
import { readExif, KIND_LABEL, PHOTO_KINDS } from '../../../src/geo/photos.js';

const IN_FORGE = typeof window.__bridge?.callBridge === 'function';
const MAX_SIDE = 1600; // pictures are scaled down before upload: quick on a phone connection, still readable
const localFiles = {
  read() { try { return JSON.parse(localStorage.getItem('geo-photo-files-local')) ?? {}; } catch { return {}; } },
  write(files) { try { localStorage.setItem('geo-photo-files-local', JSON.stringify(files)); } catch { /* storage full or unavailable */ } },
};
const dataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const cache = new Map();
/** A URL an <img> can show for a photo reference: "attachment:<id>" or an embedded data: image. */
export function loadPhoto(ref) {
  if (ref.startsWith('data:image/')) return Promise.resolve(ref);
  if (!cache.has(ref)) cache.set(ref, fetchAttachment(ref.replace('attachment:', '')).catch((e) => { cache.delete(ref); throw e; }));
  return cache.get(ref);
}
async function fetchAttachment(id) {
  if (!/^\d+$/.test(id)) throw new Error('Not a photo reference.');
  if (!IN_FORGE) {
    const url = localFiles.read()[id];
    if (!url) throw new Error('This picture is a Jira attachment; it can be shown when the app runs in Jira.');
    return url;
  }
  const { requestJira } = await import('@forge/bridge');
  // redirect=false asks Jira for the bytes themselves instead of a link to its media store.
  const res = await requestJira(`/rest/api/3/attachment/content/${id}?redirect=false`);
  if (!res.ok) throw new Error(res.status === 404 ? 'The picture is no longer attached to the work item.' : `Jira did not return the picture (HTTP ${res.status}).`);
  return URL.createObjectURL(await res.blob());
}

/** Scale a picture down to MAX_SIDE as a JPEG. A picture the browser cannot decode is returned as it is. */
async function shrink(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (blob) return blob;
  } catch { /* fall through */ }
  if (file.size > 4_000_000) throw new Error('This picture could not be scaled down and is over 4 MB. Take it as a JPEG and try again.');
  return file;
}

async function upload(blob, fileName, issueKey) {
  if (!IN_FORGE) {
    const id = String(Date.now());
    localFiles.write({ ...localFiles.read(), [id]: await dataUrl(blob) });
    return id;
  }
  const { requestJira, view } = await import('@forge/bridge');
  // From a work item the picture goes on that item; from the project page, on the one the user chose.
  const issueId = issueKey || (await view.getContext())?.extension?.issue?.id;
  if (!issueId) throw new Error('Choose the work item the photo belongs to.');
  const form = new FormData();
  form.append('file', new File([blob], fileName, { type: blob.type || 'image/jpeg' })); // Jira requires the field to be named "file"
  const res = await requestJira(`/rest/api/3/issue/${issueId}/attachments`, { method: 'POST', body: form, headers: { Accept: 'application/json' } });
  if (res.status === 403) throw new Error('You need permission to add attachments to this work item.');
  if (res.status === 413) throw new Error('Jira refused the picture as too large.');
  if (!res.ok) throw new Error(`Jira did not accept the picture (HTTP ${res.status}).`);
  const [attachment] = await res.json();
  return String(attachment.id);
}

/**
 * The "Add photo" dialog. `pickOnMap(handler)` asks the map to report the next clicks as positions
 * (and `pickOnMap(null)` stops); `showAt([lon, lat])` moves the map there and marks it.
 * The dialog covers the map, so the position is set in a step of its own: "Move" puts the dialog away
 * and a bar on the map says what to do; a click on the map moves the pin (office view), or the map moves under a fixed
 * pin (field view), and "Confirm position" brings the dialog back. On an enlarged map `mapBig()` the pin comes first: a photo with a position
 * goes straight to the bar, and "Confirm position" opens the dialog.
 * `issuesNear(lon, lat)` gives { near: [keys], nearest } for a position: with one job near, it is chosen; with
 * several, the person chooses. `kindHint(key)` gives the photo kind an open block of that work item needs
 * ({ key, kind, layerName, needed }), or null.
 */
export function setupAddPhoto({ api, pickOnMap, showAt, inExtent, onAdded, issues = null, issuesNear = null, kindHint = null, fieldView = () => false, mapCentre = null, mapBig = () => false }) {
  const open = document.getElementById('photo-open');
  const form = document.getElementById('photo-form');
  const file = document.getElementById('photo-file');
  const preview = document.getElementById('photo-preview');
  const where = document.getElementById('photo-where');
  const caption = document.getElementById('photo-caption');
  const kind = document.getElementById('photo-kind');
  const save = document.getElementById('photo-save');
  const msg = document.getElementById('photo-msg');
  let busy = false; // uploading
  // On the project page the form also asks which work item the photo belongs to, starting with the nearest job.
  const issueField = document.getElementById('photo-issue-field');
  const issue = document.getElementById('photo-issue');
  // A dropdown cuts a long summary off at its own width: the chosen work item is given in full as its tooltip.
  const showIssue = () => {
    const job = issues?.().find((j) => j.key === issue.value);
    issue.title = job ? `${job.key} · ${String(job.summary ?? '').trim()}` : '';
  };
  // Several jobs at the photo's position: none is picked for the person, and "Add to map" waits for their choice.
  const ask = document.getElementById('photo-issue-ask');
  let issueChosenByHand = false;
  let ambiguous = false;
  const updateSave = () => { save.disabled = busy || (ambiguous && !issueChosenByHand); };
  const placeholder = (on) => {
    const first = issue.options[0];
    if (on && first?.value !== '') issue.prepend(Object.assign(document.createElement('option'), { value: '', textContent: 'Choose a work item', disabled: true }));
    if (!on && first?.value === '') first.remove();
  };
  issue.addEventListener('change', () => { issueChosenByHand = true; placeholder(false); ask.hidden = true; showIssue(); hintKind(); updateSave(); });
  const listIssues = () => {
    if (!issues) return;
    issueField.hidden = false;
    const keep = issue.value;
    issue.replaceChildren(...issues().map((j) => Object.assign(document.createElement('option'), { value: j.key, textContent: `${j.key} · ${String(j.summary ?? '').trim()}` })));
    if (keep) issue.value = keep;
    showIssue();
  };
  // The work item at a position: the one job there, or the nearest when none is close. With several close by,
  // the list starts on "Choose a work item" and says which jobs are there.
  const chooseIssue = (lon, lat) => {
    if (!issuesNear || issueChosenByHand) return;
    const { near, nearest } = issuesNear(lon, lat);
    ambiguous = near.length > 1;
    placeholder(ambiguous);
    if (ambiguous) {
      issue.value = '';
      const names = near.length > 3 ? `${near.slice(0, 3).join(', ')} and ${near.length - 3} more` : `${near.slice(0, -1).join(', ')} and ${near.at(-1)}`;
      ask.textContent = `${near.length} jobs are here (${names}): choose one.`;
    } else if (near[0] ?? nearest) issue.value = near[0] ?? nearest;
    ask.hidden = !ambiguous;
    updateSave();
  };
  open.hidden = false;
  // The kind is a dropdown in the office view and a row of big buttons in the field view; both set the same value.
  const chips = document.getElementById('photo-kinds');
  const markChip = () => { for (const c of chips.children) c.setAttribute('aria-pressed', String(c.dataset.kind === kind.value)); };
  for (const k of PHOTO_KINDS) {
    kind.append(Object.assign(document.createElement('option'), { value: k, textContent: KIND_LABEL[k] }));
    const chip = Object.assign(document.createElement('button'), { type: 'button', textContent: KIND_LABEL[k] });
    chip.dataset.kind = k;
    chip.addEventListener('click', () => { kind.value = k; kindFromHint = false; markChip(); });
    chips.append(chip);
  }
  kind.addEventListener('change', () => { kindFromHint = false; markChip(); });
  markChip();
  // The kind an open block of the chosen work item needs is chosen for the person, with the reason under it. It
  // is chosen again when the work item changes; the person can still pick another.
  const kindWhy = document.getElementById('photo-kind-why');
  let kindFromHint = false;
  let hintedFor;
  function hintKind() {
    const key = issues ? issue.value : null;
    if (key === hintedFor) return;
    hintedFor = key;
    const hint = key === '' ? null : kindHint?.(key);
    if (hint) { kind.value = hint.kind; kindFromHint = true; }
    else if (kindFromHint) { kind.value = PHOTO_KINDS[0]; kindFromHint = false; }
    markChip();
    kindWhy.textContent = hint ? `${hint.key}'s ${hint.layerName} block needs ${hint.needed}.` : '';
    kindWhy.hidden = !hint;
  }

  // A picture this browser cannot draw (HEIC outside Safari, for one) is still uploaded; hide the broken preview.
  preview.addEventListener('error', () => preview.removeAttribute('src'));
  let chosen = null; // { file, exif }
  let position = null; // { lon, lat, from }
  const say = (text, bad = false) => {
    msg.textContent = text;
    msg.className = bad ? 'bad' : 'muted';
  };
  const setPosition = (lon, lat, from) => {
    position = { lon, lat, from };
    const how = from === 'photo' ? "from the photo's GPS tag" : 'placed on the map';
    where.textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)} · ${how}.`;
    where.className = 'muted';
    move.hidden = false;
    showAt([lon, lat]);
    chooseIssue(lon, lat);
    showIssue();
    hintKind();
  };

  // Placing the photo on the map: the dialog steps aside and the bar on the map says what to do.
  const move = document.getElementById('photo-move');
  const placing = document.getElementById('photo-placing');
  const placingText = document.getElementById('photo-placing-text');
  const placeDone = document.getElementById('photo-place-done');
  const placeBack = document.getElementById('photo-place-back');
  // On an enlarged map (full screen, or as tall as the screen) the dialog would cover the whole map, so a photo
  // with a position goes first to the pin: the person checks or moves it, then "Confirm position" opens the form.
  let confirming = false;
  const startPlacing = (why = '', confirm = false) => {
    confirming = confirm;
    form.hidden = true;
    placing.hidden = false;
    // "Confirm position" is always there: a click on the map moves the pin and stays on the map until it is confirmed.
    // One button: "Confirm position" once the photo has a position, and until then the way back to the form.
    placeDone.hidden = !position;
    placeBack.hidden = Boolean(position);
    placeBack.textContent = 'Back to the photo';
    const how = fieldView() ? 'Move the map until the pin sits where the photo was taken.' : 'Tap or click the map where the photo was taken.';
    placingText.textContent = confirm ? `${why}Is the pin where the photo was taken? ${fieldView() ? 'Move the map to move it.' : 'Tap or click the map to move it.'}` : `${why}${how}`;
    (placeDone.hidden ? placeBack : placeDone).focus();
  };
  const stopPlacing = () => {
    if (placing.hidden) return;
    confirming = false;
    placing.hidden = true;
    form.hidden = false;
    form.querySelector('.card').scrollIntoView({ block: 'nearest' });
    (position && !caption.value ? caption : move).focus();
  };
  move.addEventListener('click', () => startPlacing());
  placeDone.addEventListener('click', stopPlacing);
  placeBack.addEventListener('click', () => (confirming ? close() : stopPlacing()));

  let returnTo = open;
  const close = () => {
    const wasOpen = !form.hidden || !placing.hidden;
    confirming = false;
    form.hidden = true;
    placing.hidden = true;
    move.hidden = true;
    pickOnMap(null);
    chosen = position = null;
    file.value = '';
    caption.value = '';
    preview.removeAttribute('src');
    showAt(null);
    if (wasOpen && returnTo?.isConnected && returnTo.offsetParent !== null) returnTo.focus();
  };

  // A photo is always chosen from the device's files; there is no camera button. (A phone's own file chooser may
  // still offer its camera.) Photos taken beforehand keep their GPS tag more often than ones taken in a browser.
  const phone = () => window.matchMedia('(max-width: 640px)').matches;
  const pick = () => file.click();
  document.getElementById('photo-choose').addEventListener('click', pick);
  // The device's own position, for a photo with no GPS tag. The browser, or the page Jira puts the app in, may refuse.
  open.addEventListener('click', () => {
    if (!form.hidden || !placing.hidden) return close();
    returnTo = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : open;
    form.hidden = false;
    say('');
    listIssues();
    issueChosenByHand = false;
    ambiguous = false;
    placeholder(false);
    ask.hidden = true;
    hintedFor = undefined;
    hintKind();
    updateSave();
    where.textContent = 'Choose a photo first.';
    where.className = 'muted';
    document.getElementById('photo-choose').focus();
    // The file chooser opens straight away; on a phone the dialog is also brought into view for when it closes.
    if (phone() || fieldView()) form.querySelector('.card').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    pick();
  });
  document.getElementById('photo-cancel').addEventListener('click', close);
  document.getElementById('photo-close').addEventListener('click', close);
  // Escape closes the dialog; while the photo is being placed, it goes back to the dialog instead.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || busy) return;
    if (!placing.hidden) (confirming ? close() : stopPlacing());
    else if (!form.hidden) close();
  });

  const sample = document.getElementById('photo-sample');
  sample.addEventListener('click', async () => {
    sample.disabled = true;
    try {
      const res = await fetch(sampleUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await usePhoto(new File([await res.blob()], 'exercise-photo-tree.jpg', { type: 'image/jpeg' }));
      if (!caption.value) caption.value = 'Exercise: fire-damaged trees assessed along the western track';
    } catch (e) {
      say(`The sample photo could not be loaded: ${e?.message ?? e}`, true);
    } finally {
      sample.disabled = false;
    }
  });
  file.addEventListener('change', () => file.files[0] && usePhoto(file.files[0]));
  async function usePhoto(picked) {
    if (!picked.type.startsWith('image/')) return say('Choose a picture file.', true);
    const exif = readExif(await picked.slice(0, 256 * 1024).arrayBuffer()); // EXIF sits at the start of the file
    chosen = { file: picked, exif };
    preview.src = URL.createObjectURL(picked);
    position = null;
    move.hidden = true;
    pickOnMap((lon, lat) => {
      // Only while placing: the dialog is put away and the map is the person's to move or click.
      if (placing.hidden) return;
      // The map settling where the position already is (after the app moved it there) is not the user placing it.
      if (position && Math.abs(lon - position.lon) < 1e-5 && Math.abs(lat - position.lat) < 1e-5) return;
      setPosition(lon, lat, 'map');
      // The first click puts the pin down. The bar then asks about the pin in place of the longer reason it opened
      // with: on a phone that text made the bar tall enough to cover the pin at the middle of the map.
      if (placeDone.hidden) placingText.textContent = 'Is the pin where the photo was taken? Tap or click the map to move it.';
      placeDone.hidden = false; // the pin moves with each click; "Confirm position" is the answer
      placeBack.hidden = true;
    });
    if (exif.lon != null && inExtent(exif.lon, exif.lat)) setPosition(exif.lon, exif.lat, 'photo');
    else if (fieldView() && mapCentre) {
      // Field view: there is always a position. It starts at the middle of the map (the job the crew came to)
      // and follows the map as the crew moves it under the pin. The phone's own position cannot be used: Jira
      // does not pass location access to an app's frame.
      const [lon, lat] = mapCentre();
      setPosition(lon, lat, 'map');
    } else {
      // No position to start from: straight to the map, which says why.
      const why = exif.lon != null
        ? "The photo's GPS position is outside the area this map covers. "
        : 'This photo has no GPS position (phone browsers often remove it). ';
      where.className = 'bad';
      where.textContent = `${why}Use "Move" to place it.`;
      move.hidden = false;
      say('');
      return startPlacing(why);
    }
    say('');
    if (mapBig()) return startPlacing('', true);
    caption.focus();
  }

  save.addEventListener('click', async () => {
    if (!chosen) return say('Choose a photo first.', true);
    if (!position) return say('Place the photo first: use "Move".', true);
    if (caption.value.trim().length < 3) return say('Say what the photo shows.', true);
    if (issues && ambiguous && !issue.value) return say('Choose the work item the photo belongs to.', true);
    if (issues && !issue.value) return say('This project has no jobs yet. Add the photo from a work item instead.', true);
    const issueKey = issues ? issue.value : undefined;
    // What is sent is read now: Cancel or × during the upload clears the form, and the upload must still finish
    // with a photo record, not leave an attachment with none.
    const { file: picked, exif } = chosen;
    const at = position;
    const text = caption.value;
    const kindValue = kind.value;
    busy = true;
    updateSave();
    save.classList.add('busy');
    try {
      say('Uploading the photo to the work item…');
      const blob = await shrink(picked);
      const fileName = picked.name.replace(/\.[^.]+$/, '') + (blob === picked ? picked.name.match(/\.[^.]+$/)?.[0] ?? '' : '.jpg');
      const attachmentId = await upload(blob, fileName, issueKey);
      say('Placing it on the map…');
      const { photo } = await api('addPhoto', { issueKey, attachmentId, lon: at.lon, lat: at.lat, positionFrom: at.from, caption: text, kind: kindValue, takenAt: exif.takenAt, fileName });
      // The pin goes on the map straight away, and the form closes ready for the next photo.
      close();
      onAdded(photo);
    } catch (e) {
      say(`Not added: ${e?.message ?? e}`, true);
    } finally {
      busy = false;
      updateSave();
      save.classList.remove('busy');
    }
  });
}

/** Offer the photo layer as a GeoJSON file. The same file can be uploaded as a layer in Map data. */
export function setupPhotoExport(layer) {
  const button = document.getElementById('photo-export');
  const update = () => {
    button.hidden = !layer.features.length;
    // The button reads "Export" and a camera (set in main.js); the count is in its name and tooltip.
    const label = `Export ${layer.features.length} photo${layer.features.length === 1 ? '' : 's'} as GeoJSON`;
    button.setAttribute('aria-label', label);
    button.title = `${label}. The file opens in a GIS, or can be uploaded as a layer in Map data.`;
  };
  update();
  button.addEventListener('click', () => {
    const collection = { type: 'FeatureCollection', name: 'Field photos', crs_note: 'GDA2020 longitude/latitude (EPSG:7844)', features: layer.features };
    const text = JSON.stringify(collection, null, 1);
    window.__spike.photoExport = collection;
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'application/geo+json' })), download: 'field-photos.geojson' });
    document.body.append(link);
    link.click();
    link.remove();
  });
  return update;
}
