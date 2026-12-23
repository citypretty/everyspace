// @ts-check
// The page: one state object, a list that is the full equal of the picture, and the picture itself.
import { STATUS, displayName, hasFloorPlan, statusLabel } from '../../core/spatial/contract.js';
import { area, ringFromGeometry } from '../../core/spatial/geometry.js';
import { findConflicts } from '../../core/spatial/conflicts.js';
import { addNote, canConfirm, confirmObject, editDimensions } from '../../core/spatial/edits.js';
import { toGeoJSON, toGltf, toProjectJSON } from '../../core/spatial/export.js';
import { START_YAW, createView, drawSwatch } from './render.js';
import { proj, sampleBookings, sampleLot } from './sample-lot.js';

const FT = 3.28084, SQFT = 10.7639;
/** @param {string} id @returns {any} */
const $ = (id) => document.getElementById(id);
const now = () => new Date().toISOString();

const project = { objects: sampleLot(), selection: new Set(), bookings: sampleBookings(), conflicts: /** @type {any[]} */ ([]), open: /** @type {string|null} */ (null) };
const get = (/** @type {string} */ id) => project.objects.find((o) => o.id === id);
const view = createView($('picture'));
/** @type {Map<string, {li:HTMLElement, box:HTMLInputElement|null, name:HTMLElement, info:HTMLElement, more:HTMLButtonElement}>} */
const rows = new Map();
let nextBooking = 1;

/** Small element builder; text is always set as text, never as HTML. @param {string} tag @param {any} [props] @param {...any} kids @returns {any} */
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes('-') ? e.setAttribute(k, String(v)) : (/** @type {any} */ (e)[k] = v);
  e.append(...kids);
  return e;
}

const feet = (/** @type {number} */ m) => String(Math.round(m * FT * 10) / 10);
/** @param {any} o */
function sizeText(o) {
  const { width_m, length_m, height_m } = o.dimensions, sqft = Math.round(area(ringFromGeometry(o.geometry, proj)) * SQFT);
  return `${feet(width_m)} × ${feet(length_m)} ft, ${sqft.toLocaleString('en-US')} sq ft${height_m ? `, ${feet(height_m)} ft tall` : ''}`;
}

// ---- list ----
function buildRows() {
  for (const o of project.objects) {
    const name = el('b'), info = el('small'), text = el('span', {}, name, info);
    const box = o.keys.rentable ? el('input', { type: 'checkbox', onchange: () => toggle(o.id) }) : null;
    const more = el('button', { type: 'button', textContent: 'Details', 'aria-expanded': 'false', onclick: () => openDetails(project.open === o.id ? null : o.id) });
    const li = el('li', {}, el('div', { className: 'row' }, box ? el('label', {}, box, text) : el('span', { className: 'plain' }, text), more));
    li.dataset.id = o.id;
    rows.set(o.id, { li, box, name, info, more });
    $(box ? 'rentable' : 'other').append(li);
    if (box) $('booking-part').append(el('option', { value: o.id, textContent: displayName(o) }));
  }
}

function paintRows() {
  for (const o of project.objects) {
    const r = /** @type {NonNullable<ReturnType<typeof rows.get>>} */ (rows.get(o.id)), on = project.selection.has(o.id);
    r.name.textContent = o.keys.name;
    r.info.textContent = `${statusLabel(o)} · ${sizeText(o)}`;
    if (r.box) r.box.checked = on;
    r.li.classList.toggle('on', on);
    r.more.setAttribute('aria-expanded', String(project.open === o.id));
    r.more.setAttribute('aria-label', `Details for ${displayName(o)}`);
  }
}

// ---- details of one part ----
/** @type {{update:() => void, root:HTMLElement}|null} */
let details = null;

/** @param {string|null} id */
function openDetails(id) {
  details?.root.remove();
  details = null;
  project.open = id;
  if (id) { details = buildDetails(id); /** @type {any} */ (rows.get(id)).li.append(details.root); }
  view.set({ focus: id });
  if (id && view.state.zoom > 1) view.centreOn(id);
  paintRows();
}

/** @param {string} id */
function buildDetails(id) {
  const meaning = el('p'), inside = el('p'), error = el('p', { className: 'error', role: 'alert' }), history = el('div', { className: 'history' });
  const inputs = /** @type {Record<string, HTMLInputElement>} */ ({});
  const shown = /** @type {Record<string, string>} */ ({});
  const field = (/** @type {string} */ key, /** @type {string} */ label) => el('label', {}, label, (inputs[key] = el('input', { type: 'text', inputMode: 'decimal', autocomplete: 'off', name: key })));
  const confirm = el('button', { type: 'button', textContent: 'I confirm this', onclick: () => change(id, (o) => confirmObject(o, now()), 'confirmed') });
  const note = el('textarea', { name: 'note', maxLength: 500, rows: 2 });
  const sizes = el('form', { noValidate: true, onsubmit: (/** @type {Event} */ e) => {
    e.preventDefault();
    const dims = /** @type {Record<string, number>} */ ({});
    // only fields the owner really changed, so rounding to feet never moves the others
    for (const [k, i] of Object.entries(inputs)) if (i.value.trim() !== shown[k]) dims[k] = i.value.trim() === '' ? NaN : Number(i.value) / FT;
    if (!Object.keys(dims).length) { error.textContent = 'No size was changed.'; return; }
    try { change(id, (o) => editDimensions(o, dims, now(), proj), 'size saved'); error.textContent = ''; } catch (x) {
      if (!(x instanceof RangeError)) throw x;
      error.textContent = 'Type sizes in feet: width and length from 1 to 1,640, height from 0 to 328.';
    }
  } }, el('div', { className: 'sizes' }, field('width_m', 'Width (ft)'), field('length_m', 'Length (ft)'), field('height_m', 'Height (ft)')), error, el('button', { type: 'submit', textContent: 'Save size' }));
  const notes = el('form', { onsubmit: (/** @type {Event} */ e) => {
    e.preventDefault();
    if (note.value.trim()) { change(id, (o) => addNote(o, note.value, now()), 'note added'); note.value = ''; }
  } }, el('label', {}, 'Note', note), el('button', { type: 'submit', textContent: 'Add note' }));

  const update = () => {
    const o = get(id);
    meaning.textContent = `${statusLabel(o)[0].toUpperCase()}${statusLabel(o).slice(1)}. ${STATUS[/** @type {keyof typeof STATUS} */ (o.geometry_status)].text}`;
    inside.hidden = o.type !== 'building';
    inside.textContent = hasFloorPlan(o) ? 'Floor plan provided by the owner.' : 'No floor plan provided. We do not guess what is inside.';
    for (const [k, i] of Object.entries(inputs)) i.value = shown[k] = feet(o.dimensions[k]);
    confirm.disabled = !canConfirm(o);
    confirm.textContent = o.geometry_status === 'owner_confirmed' ? 'You confirmed this' : o.geometry_status === 'hypothetical' ? 'Imagined parts cannot be confirmed' : 'I confirm this';
    history.replaceChildren(el('div', { textContent: `Source: ${o.sources.map((/** @type {any} */ s) => s.name).join('; ')}` }),
      o.edits.length ? el('ul', { 'aria-label': 'Your changes' }, ...o.edits.map((/** @type {any} */ e) => el('li', { textContent: editText(e) }))) : 'No changes yet.');
  };
  update();
  return { update, root: el('div', { className: 'details' }, meaning, inside, confirm, sizes, notes, history) };
}

/** @param {any} e */
function editText(e) {
  if (e.field === 'note') return `Note: ${e.to}`;
  if (e.field === 'geometry_status') return `Label: ${STATUS[/** @type {keyof typeof STATUS} */ (e.from)].label} → ${STATUS[/** @type {keyof typeof STATUS} */ (e.to)].label}`;
  return `${e.field.replace('dimensions.', '').replace('_m', '')}: ${feet(e.from)} → ${feet(e.to)} ft`;
}

/** @param {string} id @param {(o:any) => any} fn @param {string} said */
function change(id, fn, said) {
  project.objects = project.objects.map((o) => (o.id === id ? fn(o) : o));
  view.setScene(project.objects, proj);
  details?.update();
  refresh(`${displayName(get(id))}: ${said}.`);
}

// ---- ticks, clashes, bookings ----
/** @param {string} id */
function toggle(id) {
  const on = !project.selection.delete(id);
  if (on) project.selection.add(id);
  view.set({ selected: project.selection });
  refresh(`${displayName(get(id))} ${on ? 'ticked' : 'unticked'}.`);
}

/** @param {string} [said] */
function refresh(said) {
  project.conflicts = findConflicts(project.objects, project.selection, project.bookings);
  paintRows();
  const n = project.conflicts.length, ticked = project.selection.size;
  $('problems').replaceChildren(...project.conflicts.map((c) => { const li = el('li', { className: c.level }, el('strong', { textContent: c.level === 'check' ? `To check: ${c.title}` : c.title }), el('p', { textContent: c.text })); li.dataset.rule = c.rule; return li; }));
  $('problems-title').textContent = n ? `What clashes (${n})` : 'What clashes';
  $('no-problems').hidden = n > 0;
  $('no-problems').textContent = ticked < 2 ? 'Tick two or more parts to see if they clash.' : 'No clash found between the parts you ticked. We only check what is recorded here.';
  if (said) $('status').textContent = `${said} ${ticked} ticked, ${n} ${n === 1 ? 'clash' : 'clashes'}.`;
  paintBookings();
}

function paintBookings() {
  $('bookings').replaceChildren(...project.bookings.map((b) => {
    const o = get(b.object_id), text = `${displayName(o)}: ${b.start.replace('T', ' ')} to ${b.end.replace('T', ' ')}`;
    return el('li', {}, el('span', { textContent: project.selection.has(b.object_id) ? text : `${text} (not checked: part is not ticked)` }),
      el('button', { type: 'button', textContent: 'Remove', 'aria-label': `Remove booking, ${text}`, onclick: () => {
        project.bookings = project.bookings.filter((x) => x !== b);
        refresh('Booking removed.');
        $('booking-part').focus(); // the button is gone; keep the keyboard in this section
      } }));
  }));
}

$('booking-form').addEventListener('submit', (/** @type {Event} */ e) => {
  e.preventDefault();
  const start = $('booking-start').value, end = $('booking-end').value, ok = start && end && start < end;
  $('booking-error').textContent = ok ? '' : 'The end must be after the start.';
  if (!ok) return;
  project.bookings = [...project.bookings, { id: `mine_${nextBooking++}`, object_id: $('booking-part').value, start, end }];
  refresh('Booking added.');
});

// ---- picture controls ----
function paintTools() {
  const { flat, zoom } = view.state;
  $('mode-flat').setAttribute('aria-pressed', String(flat));
  $('mode-3d').setAttribute('aria-pressed', String(!flat));
  $('turn-left').disabled = $('turn-right').disabled = flat;
  $('zoom-in').disabled = zoom >= 4;
  $('zoom-out').disabled = zoom <= 0.5;
  $('picture').classList.toggle('zoomed', zoom > 1);
}
/** @param {any} change */
const look = (change) => { view.set(change); paintTools(); };
/** @param {number} f */
const zoomBy = (f) => {
  const zoom = Math.max(0.5, Math.min(4, view.state.zoom * f)), k = zoom / view.state.zoom;
  look({ zoom, pan: zoom <= 1 ? [0, 0] : view.state.pan.map((p) => p * k) });
};
$('mode-flat').onclick = () => look({ flat: true, pan: [0, 0] });
$('mode-3d').onclick = () => look({ flat: false, pan: [0, 0] });
$('turn-left').onclick = () => look({ yaw: view.state.yaw - Math.PI / 4 });
$('turn-right').onclick = () => look({ yaw: view.state.yaw + Math.PI / 4 });
$('zoom-in').onclick = () => zoomBy(Math.SQRT2);
$('zoom-out').onclick = () => zoomBy(Math.SQRT1_2);
$('reset').onclick = () => look({ yaw: START_YAW, zoom: 1, pan: [0, 0] });

/** @type {{x:number, y:number, pan:number[], moved:boolean}|null} */
let drag = null;
const canvas = $('picture');
canvas.addEventListener('pointerdown', (/** @type {PointerEvent} */ e) => { if (e.isPrimary && e.button === 0) { drag = { x: e.clientX, y: e.clientY, pan: view.state.pan, moved: false }; canvas.setPointerCapture(e.pointerId); } });
canvas.addEventListener('pointermove', (/** @type {PointerEvent} */ e) => {
  if (!drag || !e.isPrimary) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.hypot(dx, dy) > 8) drag.moved = true;
  if (drag.moved && view.state.zoom > 1) view.set({ pan: [drag.pan[0] + dx, drag.pan[1] + dy] });
});
canvas.addEventListener('pointercancel', () => { drag = null; });
canvas.addEventListener('pointerup', (/** @type {PointerEvent} */ e) => {
  const tap = drag && !drag.moved;
  drag = null;
  if (!tap) return;
  const r = canvas.getBoundingClientRect(), id = view.pick(e.clientX - r.left, e.clientY - r.top);
  if (!id) return;
  if (get(id).keys.rentable) toggle(id); else $('status').textContent = `${displayName(get(id))}: not for rent.`;
  openDetails(id);
});

// ---- files ----
/** @param {string} name @param {string} type @param {any} data */
function save(name, type, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type }));
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $('status').textContent = `Saved ${name}.`;
}
$('save-geojson').onclick = () => save('sample-lot.geojson', 'application/geo+json', toGeoJSON(project.objects));
$('save-json').onclick = () => save('sample-lot.json', 'application/json', toProjectJSON({ ...project, selection: [...project.selection], made_up: true }, now()));
$('save-gltf').onclick = () => save('sample-lot.gltf', 'model/gltf+json', toGltf(project.objects));

// ---- start ----
for (const [status, s] of Object.entries(STATUS)) {
  const swatch = el('canvas', { 'aria-hidden': 'true' });
  drawSwatch(swatch, status);
  $('legend').append(el('li', { title: s.text }, swatch, s.label));
}
buildRows();
view.setScene(project.objects, proj);
new ResizeObserver(([e]) => view.resize(Math.round(e.contentRect.width), Math.round(e.contentRect.height))).observe($('frame'));
look({ flat: matchMedia('(max-width: 720px), (prefers-reduced-motion: reduce)').matches });
refresh();
/** For the browser test and the console; this page is a lab. */
/** @type {any} */ (window).spaces3d = { view, project };
