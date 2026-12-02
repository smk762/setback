// Field photos in the page: loading a picture for the info dialog, adding a photo from a work item, and
// exporting the photo layer as GeoJSON.
// In Jira the picture is uploaded to the work item, and read back, as the signed-in user through the Forge
// bridge. Local runs keep small copies in localStorage so the same screens can be exercised.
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
 * The "Add photo" form on a work item. `pickOnMap(handler)` asks the map to report the next clicks as positions
 * (and `pickOnMap(null)` stops); `showAt([lon, lat])` moves the map there and marks it.
 */
export function setupAddPhoto({ api, pickOnMap, showAt, inExtent, onAdded, issues = null, nearestIssue = null, fieldView = () => false, mapCentre = null }) {
  const open = document.getElementById('photo-open');
  const form = document.getElementById('photo-form');
  const file = document.getElementById('photo-file');
  const preview = document.getElementById('photo-preview');
  const where = document.getElementById('photo-where');
  const caption = document.getElementById('photo-caption');
  const kind = document.getElementById('photo-kind');
  const save = document.getElementById('photo-save');
  const msg = document.getElementById('photo-msg');
  // On the project page the form also asks which work item the photo belongs to, starting with the nearest job.
  const issueField = document.getElementById('photo-issue-field');
  const issue = document.getElementById('photo-issue');
  let issueChosenByHand = false;
  issue.addEventListener('change', () => { issueChosenByHand = true; });
  const listIssues = () => {
    if (!issues) return;
    issueField.hidden = false;
    const keep = issue.value;
    issue.replaceChildren(...issues().map((j) => Object.assign(document.createElement('option'), { value: j.key, textContent: `${j.key} · ${String(j.summary ?? '').slice(0, 60)}` })));
    if (keep) issue.value = keep;
  };
  open.hidden = false;
  // The kind is a dropdown in the office view and a row of big buttons in the field view; both set the same value.
  const chips = document.getElementById('photo-kinds');
  const markChip = () => { for (const c of chips.children) c.setAttribute('aria-pressed', String(c.dataset.kind === kind.value)); };
  for (const k of PHOTO_KINDS) {
    kind.append(Object.assign(document.createElement('option'), { value: k, textContent: KIND_LABEL[k] }));
    const chip = Object.assign(document.createElement('button'), { type: 'button', textContent: KIND_LABEL[k] });
    chip.dataset.kind = k;
    chip.addEventListener('click', () => { kind.value = k; markChip(); });
    chips.append(chip);
  }
  kind.addEventListener('change', markChip);
  markChip();

  let chosen = null; // { file, exif }
  let position = null; // { lon, lat, from }
  const say = (text, bad = false) => {
    msg.textContent = text;
    msg.className = bad ? 'bad' : 'muted';
  };
  const setPosition = (lon, lat, from) => {
    position = { lon, lat, from };
    const how = { photo: "from the photo's GPS tag", device: "from this device's position", map: 'placed on the map' }[from];
    where.textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)} · ${how}. ${fieldView() ? 'Move the map until the pin sits where the photo was taken.' : 'Tap or click the map to move it.'}`;
    where.className = 'muted';
    showAt([lon, lat]);
    if (nearestIssue && !issueChosenByHand) issue.value = nearestIssue(lon, lat) ?? issue.value;
  };
  const close = () => {
    form.hidden = true;
    pickOnMap(null);
    chosen = position = null;
    file.value = '';
    caption.value = '';
    preview.removeAttribute('src');
    showAt(null);
  };

  // A phone gets two clear choices, camera or gallery. On a wide screen there is no camera to offer, so the
  // file chooser opens straight away.
  const phone = () => window.matchMedia('(max-width: 640px)').matches;
  const pick = (camera) => {
    if (camera) file.setAttribute('capture', 'environment');
    else file.removeAttribute('capture');
    file.click();
  };
  document.getElementById('photo-take').addEventListener('click', () => pick(true));
  document.getElementById('photo-choose').addEventListener('click', () => pick(false));
  // The device's own position, for a photo with no GPS tag. The browser, or the page Jira puts the app in, may refuse.
  // `quiet` is the try made by itself after a photo is taken in the field view: it says nothing if it fails.
  const useDevice = (quiet = false) => {
    if (!chosen) return say('Take or choose a photo first.', true);
    if (!navigator.geolocation) return quiet || say('This device does not offer its position here. Move the map instead.', true);
    if (!quiet) say('Finding this device…');
    const photoThen = chosen;
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (chosen !== photoThen || (quiet && position?.from !== 'map')) return; // the user moved on, or a better position arrived
        if (!inExtent(coords.longitude, coords.latitude)) return quiet || say('This device is outside the area this map covers. Move the map to where the photo was taken.', true);
        setPosition(coords.longitude, coords.latitude, 'device');
        say(`Placed at this device's position, accurate to about ${Math.round(coords.accuracy)} m. Move the map to adjust it.`);
      },
      () => quiet || say('The position of this device is not available here. Move the map to where the photo was taken.', true),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  };
  document.getElementById('photo-here').addEventListener('click', () => useDevice(false));

  open.addEventListener('click', () => {
    if (!form.hidden) return close();
    form.hidden = false;
    say('');
    listIssues();
    issueChosenByHand = false;
    where.textContent = phone() || fieldView() ? 'Take a photo, or choose one you already took.' : 'Choose a photo first.';
    // Field view: one tap goes straight to the camera. Office view on a phone: the two choices. Desktop: the file chooser.
    if (fieldView()) pick(true);
    else if (phone()) form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    else pick(false);
  });
  document.getElementById('photo-cancel').addEventListener('click', close);

  file.addEventListener('change', async () => {
    const picked = file.files[0];
    if (!picked) return;
    if (!picked.type.startsWith('image/')) return say('Choose a picture file.', true);
    const exif = readExif(await picked.slice(0, 256 * 1024).arrayBuffer()); // EXIF sits at the start of the file
    chosen = { file: picked, exif };
    preview.src = URL.createObjectURL(picked);
    position = null;
    pickOnMap((lon, lat) => {
      // The map settling where the position already is (after the app moved it there) is not the user placing it.
      if (position && Math.abs(lon - position.lon) < 1e-5 && Math.abs(lat - position.lat) < 1e-5) return;
      setPosition(lon, lat, 'map');
    });
    if (exif.lon != null && inExtent(exif.lon, exif.lat)) setPosition(exif.lon, exif.lat, 'photo');
    else if (fieldView() && mapCentre) {
      // Field view: there is always a position. It starts at the middle of the map (the job the crew came to),
      // moves to the device's position if the phone gives one, and follows the map as the crew adjusts it.
      const [lon, lat] = mapCentre();
      setPosition(lon, lat, 'map');
      useDevice(true);
    } else {
      where.className = 'bad';
      where.textContent = exif.lon != null
        ? "The photo's GPS position is outside the area this map covers. Tap the map where it was taken."
        : 'This photo has no GPS position (phone browsers often remove it). Tap the map where it was taken, or use this device\'s position.';
    }
    say('');
    caption.focus();
  });

  save.addEventListener('click', async () => {
    if (!chosen) return say('Choose a photo first.', true);
    if (!position) return say('Click the map where the photo was taken.', true);
    if (caption.value.trim().length < 3) return say('Say what the photo shows.', true);
    if (issues && !issue.value) return say('This project has no jobs yet. Add the photo from a work item instead.', true);
    const issueKey = issues ? issue.value : undefined;
    save.disabled = true;
    save.classList.add('busy');
    try {
      say('Uploading the photo to the work item…');
      const blob = await shrink(chosen.file);
      const fileName = chosen.file.name.replace(/\.[^.]+$/, '') + (blob === chosen.file ? chosen.file.name.match(/\.[^.]+$/)?.[0] ?? '' : '.jpg');
      const attachmentId = await upload(blob, fileName, issueKey);
      say('Placing it on the map…');
      const { photo } = await api('addPhoto', { issueKey, attachmentId, lon: position.lon, lat: position.lat, positionFrom: position.from, caption: caption.value, kind: kind.value, takenAt: chosen.exif.takenAt, fileName });
      // The pin goes on the map straight away, and the form closes ready for the next photo.
      close();
      onAdded(photo);
    } catch (e) {
      say(`Not added: ${e?.message ?? e}`, true);
    } finally {
      save.disabled = false;
      save.classList.remove('busy');
    }
  });
}

/** Offer the photo layer as a GeoJSON file. The same file can be uploaded as a layer in Map data. */
export function setupPhotoExport(layer) {
  const button = document.getElementById('photo-export');
  const update = () => {
    button.hidden = !layer.features.length;
    button.textContent = `Export ${layer.features.length} photo${layer.features.length === 1 ? '' : 's'} (GeoJSON)`;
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
