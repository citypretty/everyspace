// Host Console: receipts. The host photographs a receipt; the photo is shrunk in the page and (when the receipt-read function is
// switched on) a reader suggests the vendor, date, total, tax and category. The host can change every field, and what they type
// always wins. Saving puts two files in the host's own private folder: the shrunk photo and the record. The year's receipts are
// then added up by category and can be downloaded as a spreadsheet for the host's accountant.
// This is record keeping. Nothing here gives tax advice or prepares a return, and no wording here may suggest it does.
//
// State lives in a store, not in the DOM, so the page can redraw around the panel without losing a half-filled receipt.
// Everything shown is inserted as text. Nothing here talks to the network itself: the reader and every storage call are passed in.
import { shrinkInBrowser } from './photos.js';
import {
  RECEIPT_CATEGORIES, RECEIPT_CATEGORY_IDS, RECEIPT_FIELDS, MAX_VENDOR, normalizeReceipt, checkReasons, applyEdits, isReceiptId, receiptPaths,
  makeRecord, parseRecord, needsCheck, yearOf, yearsOf, summarizeYear, toCsv, toDollars, categoryLabel,
} from '../core/receipts.js';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** The storage bucket takes files up to 3 MB. A photo shrunk to 1,024 px is far smaller. */
export const MAX_STORED_BYTES = 3 * 1024 * 1024;
export const LIST_PAGE = 100;
export const MAX_FILES = 4000;
const HEIF_TYPES = ['image/heic', 'image/heif'];
const TYPES = ['image/jpeg', 'image/png', 'image/webp', ...HEIF_TYPES];
const ACCEPT = [...TYPES, '.heic', '.heif'].join(',');
const formatRefusal = (file) => `${file.name}: use a JPEG, PNG or WebP photo`;

const BY_HAND = 'Type the details from the receipt yourself.';
export const READER_OFF = `The receipt reader isn't switched on yet. ${BY_HAND}`;
const READER_FAILED = `The receipt could not be read this time. ${BY_HAND}`;
const SAVE_FAILED = 'The receipt could not be saved. What you entered is still here. Check your connection and press Save again.';
const REASONS = {
  unsure: 'The reader was not sure about this receipt.',
  no_total: 'The total could not be read.',
  no_date: 'The date could not be read.',
};

const randomId = () => {
  try { return crypto.randomUUID().replace(/-/g, '').slice(0, 20); } catch { /* an old browser or plain http */ }
  return Array.from({ length: 20 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
};
const blobOf = (image) => {
  const bin = atob(image.data); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/jpeg' });
};
async function pool(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

/**
 * @typedef {import('../core/receipts.js').ReceiptRecord} ReceiptRecord
 * @typedef {{key: number, mode: 'new' | 'edit', id: string, src: string, image: {media_type: string, data: string} | null, reading: boolean,
 *   base: object | null, read: object | null, readNote: string, edits: Record<string, string>, place_id: string | null, checked: boolean,
 *   saving: boolean, error: string, photoSent: boolean, original: ReceiptRecord | null}} Draft
 * @typedef {{unavailable?: boolean, error?: string, receipt?: unknown}} ReadResult
 * @param {{
 *   userId: () => string | null,
 *   list: (folder: string, opts: {limit: number, offset: number}) => Promise<Array<{name: string}>>,
 *   download: (path: string) => Promise<Blob | string>,
 *   upload: (path: string, body: Blob, opts: {contentType: string, upsert: boolean}) => Promise<unknown>,
 *   remove: (paths: string[]) => Promise<unknown>,
 *   read?: (image: {media_type: string, data: string}) => Promise<ReadResult>,
 *   places?: () => Array<{id: string, title: string}>,
 *   shrink?: (file: Blob) => Promise<{media_type: string, data: string}>,
 *   now?: () => Date, makeId?: () => string,
 * }} deps  Every storage function rejects (throws) when it fails. Paths are `<user id>/<receipt id>.jpg` and `.json`.
 */
export function createReceiptStore(deps) {
  /** @type {ReceiptRecord[]} */ let receipts = [];
  /** @type {Draft | null} */ let draft = null;
  /** @type {number | null} */ let chosenYear = null;
  const listeners = new Set();
  const info = { list: /** @type {'idle' | 'loading' | 'ready' | 'error'} */ ('idle'), reader: /** @type {'unknown' | 'on' | 'off'} */ ('unknown'), skipped: 0, note: '' };
  /** Receipts saved or removed here since the page loaded: they win over a listing that was already on its way. */
  const touched = new Map();
  let seq = 0, loading = null;
  const notify = () => { for (const f of [...listeners]) f(); };
  const shrink = deps.shrink ?? shrinkInBrowser;
  const now = () => (typeof deps.now === 'function' ? deps.now() : new Date());
  const places = () => { try { return (deps.places?.() ?? []).filter((p) => p && typeof p.id === 'string'); } catch { return []; } };
  const patch = (key, p) => { if (draft && draft.key === key) { draft = { ...draft, ...p }; return true; } return false; };
  const freeDraft = () => { if (draft?.src.startsWith('blob:')) { try { URL.revokeObjectURL(draft.src); } catch { /* already gone */ } } };
  const paths = (id) => { let uid = null; try { uid = deps.userId(); } catch { uid = null; } return receiptPaths(uid, id); };

  async function load() {
    if (loading) return loading;
    info.list = 'loading'; notify();
    loading = (async () => {
      try {
        const folder = paths('00000000')?.folder;
        if (!folder) throw new Error('not signed in');
        const names = [];
        for (let offset = 0; offset < MAX_FILES; offset += LIST_PAGE) {
          const page = await deps.list(folder, { limit: LIST_PAGE, offset });
          if (!Array.isArray(page)) throw new Error('no listing');
          for (const f of page) if (typeof f?.name === 'string') names.push(f.name);
          if (page.length < LIST_PAGE) break;
        }
        const ids = [...new Set(names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter(isReceiptId))];
        const read = await pool(ids, 6, async (id) => {
          try { const body = await deps.download(`${folder}/${id}.json`); return parseRecord(JSON.parse(typeof body === 'string' ? body : await body.text()), id); } catch { return null; }
        });
        const loaded = read.filter((r) => r && !touched.has(r.id));
        receipts = [...loaded, ...[...touched.values()].filter(Boolean)];
        info.skipped = read.filter((r) => !r).length; info.list = 'ready';
      } catch { info.list = 'error'; }
      loading = null; notify();
    })();
    return loading;
  }

  return {
    get receipts() { return receipts; },
    get draft() { return draft; },
    info,
    places,
    subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
    load,
    /** The year the list shows: the one the host chose, else this year if it has receipts, else the newest year that has, else this year. */
    get year() {
      if (chosenYear != null) return chosenYear;
      const ys = yearsOf(receipts), cur = now().getFullYear();
      return ys.includes(cur) || !ys.length ? cur : ys[0];
    },
    /** The years offered: every year with a receipt, and this year. Newest first. */
    get years() { return [...new Set([...yearsOf(receipts), now().getFullYear(), this.year])].sort((a, b) => b - a); },
    setYear(y) { const n = Number(y); if (Number.isInteger(n)) { chosenYear = n; notify(); } },
    /** The fields the form shows: what the owner typed where they typed, else what the reader (or the saved record) said. */
    fields() { return draft ? applyEdits(draft.base, draft.edits) : null; },
    /** Why the open receipt wants a check, as ids (see core/receipts.js checkReasons). */
    reasons() { return draft?.read ? checkReasons(draft.read) : []; },

    /** A photo was chosen: shrink it, open the form, and ask the reader. @param {File} file @returns {Promise<{ok: boolean, refused?: string}>} */
    async start(file) {
      if (draft) return { ok: false, refused: 'Save or cancel the receipt that is open first.' };
      if (!file || !TYPES.includes(file.type)) return { ok: false, refused: formatRefusal(file ?? { name: 'That file' }) };
      if (file.size > MAX_FILE_BYTES) return { ok: false, refused: `${file.name}: larger than 20 MB` };
      const key = ++seq;
      let image;
      try { const s = await shrink(file); image = { media_type: 'image/jpeg', data: s.data }; if (s.media_type !== 'image/jpeg' || !s.data) throw new Error('not a jpeg'); }
      catch { return { ok: false, refused: formatRefusal(file) }; } // a photo the browser cannot decode (HEIC on most browsers) cannot be kept
      if (draft || key !== seq) return { ok: false };
      const ps = places();
      draft = { key, mode: 'new', id: (typeof deps.makeId === 'function' ? deps.makeId() : randomId()), src: `data:image/jpeg;base64,${image.data}`, image, reading: true, base: null, read: null,
        readNote: '', edits: {}, place_id: ps.length === 1 ? ps[0].id : null, checked: false, saving: false, error: '', photoSent: false, original: null };
      info.note = ''; notify();
      /** @type {ReadResult} */ let out;
      if (typeof deps.read !== 'function') out = { unavailable: true };
      else { try { out = await deps.read({ media_type: image.media_type, data: image.data }); } catch { out = {}; } } // a reader that throws is a reader that failed: said below
      if (!draft || draft.key !== key) return { ok: true }; // saved or cancelled while it was being read
      if (out?.unavailable) { info.reader = 'off'; patch(key, { reading: false, readNote: READER_OFF }); }
      else if (out?.error || !out?.receipt || typeof out.receipt !== 'object') patch(key, { reading: false, readNote: typeof out?.error === 'string' && out.error.trim() ? `${out.error.trim().slice(0, 200)} ${BY_HAND}` : READER_FAILED });
      else { info.reader = 'on'; const read = normalizeReceipt(out.receipt, 'reader'); patch(key, { reading: false, read, base: read }); }
      notify();
      return { ok: true };
    },
    /** Open a saved receipt in the form. Its photo is fetched for the host to compare against. */
    edit(id) {
      const rec = receipts.find((r) => r.id === id);
      if (!rec || draft) return false;
      const key = ++seq;
      draft = { key, mode: 'edit', id, src: '', image: null, reading: false, base: rec, read: rec.read, readNote: '', edits: {}, place_id: rec.place_id, checked: rec.checked, saving: false, error: '', photoSent: true, original: rec };
      info.note = ''; notify();
      const p = paths(id);
      if (p) Promise.resolve().then(() => deps.download(p.photo)).then((body) => {
        if (!(body instanceof Blob) || !draft || draft.key !== key) return;
        patch(key, { src: URL.createObjectURL(body) }); notify();
      }).catch(() => { if (patch(key, { readNote: 'The photo of this receipt could not be loaded.' })) notify(); });
      return true;
    },
    /** The owner typed or chose something: from now on that field is theirs. */
    setField(field, value) {
      if (!draft || draft.saving || !RECEIPT_FIELDS.includes(field)) return;
      draft = { ...draft, edits: { ...draft.edits, [field]: String(value ?? '') }, error: '' }; notify();
    },
    setPlace(id) { if (!draft || draft.saving) return; draft = { ...draft, place_id: places().some((p) => p.id === id) ? id : null }; notify(); },
    setChecked(on) { if (!draft || draft.saving) return; draft = { ...draft, checked: on === true }; notify(); },

    /** Save the open receipt: the photo (a new receipt only), then the record. A failure leaves the form as it was, with a reason. */
    async save() {
      const d = draft;
      if (!d || d.saving) return false;
      const stop = (error) => { patch(d.key, { saving: false, error }); notify(); return false; };
      const f = applyEdits(d.base, d.edits);
      const typed = (k) => (Object.prototype.hasOwnProperty.call(d.edits, k) ? d.edits[k].trim() : '');
      if (typed('total') && f.total == null) return stop('The total should be a plain amount, like 70.00.');
      if (f.total == null) return stop('Add the total before saving.');
      if (typed('tax') && toDollars(typed('tax'), { zero: true }) == null) return stop('The tax should be a plain amount, like 6.07, or left empty.');
      if (f.tax == null && (toDollars(typed('tax') || d.base?.tax, { zero: true }) ?? 0) > f.total) return stop('The tax is larger than the total. Check both.');
      if (f.date == null) return stop('Add the date, so this receipt goes in the right year.');
      const p = paths(d.id);
      if (!p) return stop('Sign in again to save receipts.');
      const place = places().find((x) => x.id === d.place_id) ?? null;
      const rec = makeRecord({ id: d.id, fields: f, read: d.read, place_id: place?.id ?? null, place: place?.title ?? '',
        checked: d.read && checkReasons(d.read).length ? d.checked : false, added_at: d.original?.added_at ?? now().toISOString() });
      if (!rec) return stop(SAVE_FAILED);
      patch(d.key, { saving: true, error: '' }); notify();
      try {
        if (!d.photoSent) {
          const photo = blobOf(d.image);
          if (photo.size > MAX_STORED_BYTES) return stop('This photo is too large to keep. Take it again from a little further away.');
          await deps.upload(p.photo, photo, { contentType: 'image/jpeg', upsert: true });
          patch(d.key, { photoSent: true });
        }
        await deps.upload(p.record, new Blob([JSON.stringify(rec)], { type: 'application/json' }), { contentType: 'application/json', upsert: true });
      } catch { return stop(SAVE_FAILED); }
      touched.set(rec.id, rec);
      receipts = [...receipts.filter((r) => r.id !== rec.id), rec];
      if (draft?.key === d.key) { freeDraft(); draft = null; }
      chosenYear = yearOf(rec) ?? chosenYear;
      info.note = d.mode === 'edit' ? 'Receipt updated.' : 'Receipt saved.'; notify();
      return true;
    },
    /** Close the form without saving. A photo already sent for a receipt that was never saved is taken back out. */
    cancel() {
      const d = draft; if (!d || d.saving) return;
      if (d.mode === 'new' && d.photoSent) { const p = paths(d.id); if (p) Promise.resolve().then(() => deps.remove([p.photo])).catch(() => { /* an unused photo stays in the host's own folder */ }); }
      freeDraft(); draft = null; seq++; info.note = ''; notify();
    },
    /** Remove a saved receipt: both of its files. */
    async remove(id) {
      const p = paths(id);
      if (!p || !receipts.some((r) => r.id === id)) return false;
      try { await deps.remove([p.photo, p.record]); } catch { info.note = 'The receipt could not be removed. Try again.'; notify(); return false; }
      touched.set(id, null);
      receipts = receipts.filter((r) => r.id !== id);
      info.note = 'Receipt removed.'; notify();
      return true;
    },
    /** The chosen year as a spreadsheet file. */
    csv() { const y = this.year; return { name: `everyspace-receipts-${y}.csv`, text: toCsv(receipts.filter((r) => yearOf(r) === y)) }; },
    destroy() { freeDraft(); draft = null; seq++; receipts = []; listeners.clear(); },
  };
}

function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
}

const dollars = (n) => Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (iso) => (iso ? `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}` : 'No date');
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Saves text as a file from the page. */
function saveFileInBrowser(name, text) {
  const url = URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/csv;charset=utf-8' })); // the mark at the start lets spreadsheet programs read accented names
  const a = h('a', { href: url, download: name, hidden: true });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* already gone */ } }, 10000);
}

/**
 * @param {HTMLElement} root
 * @param {ReturnType<typeof createReceiptStore>} store
 * @param {{ saveFile?: (name: string, text: string) => void }} [deps]
 * @returns {{destroy(): void}}
 */
export function mountReceipts(root, store, deps = {}) {
  const saveFile = deps.saveFile ?? saveFileInBrowser;
  const uid = Math.random().toString(36).slice(2, 8);
  const live = h('p', { class: 'rc-status', role: 'status', 'aria-live': 'polite', 'data-rc': 'status' });
  let said = ''; // what the panel itself last announced (a refused file), until the store has something newer to say
  const input = h('input', { type: 'file', class: 'rc-file', accept: ACCEPT, id: `rc-file-${uid}`, 'data-rc': 'file' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0]; input.value = '';
    if (!file) return;
    said = 'Getting the photo ready…'; draw();
    const out = await store.start(file);
    said = out.refused ?? ''; draw();
  });
  const pick = h('label', { class: 'btn primary rc-pick', for: input.id }, 'Add a receipt');
  const bar = h('div', { class: 'rc-bar' }, input, pick);
  const notes = h('div', {},
    h('p', { class: 'rc-note tiny muted', 'data-rc': 'how' }, 'Take a photo of a receipt, or choose one you already have. Check what was read, correct anything, and save it.'),
    h('p', { class: 'rc-note tiny muted', 'data-rc': 'privacy' }, 'To read a receipt, Everyspace sends a smaller copy of the photo to Claude, a service made by Anthropic. The photo and the details you save are kept in a private folder of your account that other hosts cannot open.'));
  const readerLine = h('p', { class: 'rc-note small', 'data-rc': 'reader', hidden: true });
  const formSlot = h('div', { 'data-rc': 'form-slot' });
  const listSlot = h('div', { class: 'rc-year', 'data-rc': 'year-slot' });
  /** @type {{key: number, el: HTMLElement, patch: () => void, focus: () => void} | null} */ let form = null;
  let confirming = null; // the receipt whose Remove is waiting for a yes
  let lastNote = '';

  function buildForm(key) {
    const field = (name, label, control, hintAttrs = {}) => {
      const hint = h('span', { class: 'rc-hint tiny', 'data-rc': `hint-${name}`, id: `rc-${name}-hint-${uid}`, hidden: true, ...hintAttrs });
      control.id = `rc-${name}-${uid}`; control.setAttribute('aria-describedby', hint.id); control.dataset.rc = name;
      return { control, hint, el: h('div', { class: 'rc-field' }, h('label', { for: control.id }, label), control, hint) };
    };
    const text = (name, attrs) => { const el = h('input', { type: 'text', autocomplete: 'off', ...attrs }); el.addEventListener('input', () => store.setField(name, el.value)); return el; };
    const vendor = field('vendor', 'Vendor', text('vendor', { maxlength: MAX_VENDOR }));
    const dateEl = h('input', { type: 'date', min: '2000-01-01', max: '2100-12-31' });
    for (const ev of ['input', 'change']) dateEl.addEventListener(ev, () => store.setField('date', dateEl.value));
    const date = field('date', 'Date on the receipt', dateEl);
    const total = field('total', 'Total paid, in dollars', text('total', { inputmode: 'decimal', placeholder: '0.00' }));
    const tax = field('tax', 'Tax on the receipt, if any', text('tax', { inputmode: 'decimal', placeholder: '0.00' }));
    const catEl = h('select', {}, h('option', { value: '' }, 'Choose a category'), RECEIPT_CATEGORY_IDS.map((id) => h('option', { value: id }, RECEIPT_CATEGORIES[id].label)));
    catEl.addEventListener('change', () => store.setField('category', catEl.value));
    const category = field('category', 'Category', catEl);
    const placeEl = h('select', {});
    placeEl.addEventListener('change', () => store.setPlace(placeEl.value));
    const place = field('place', 'Which place is it for?', placeEl);
    const controls = { vendor: vendor.control, date: date.control, total: total.control, tax: tax.control, category: category.control };
    const img = h('img', { class: 'rc-photo', alt: 'The receipt you added', 'data-rc': 'photo', hidden: true });
    const chip = h('span', { class: 'chip', 'data-rc': 'badge' });
    const why = h('p', { class: 'rc-why small', 'data-rc': 'why', hidden: true });
    const tick = h('input', { type: 'checkbox', id: `rc-checked-${uid}`, 'data-rc': 'checked' });
    tick.addEventListener('change', () => store.setChecked(tick.checked));
    const tickRow = h('label', { class: 'rc-tick', for: tick.id, hidden: true }, tick, h('span', {}, 'I have checked these details against the receipt'));
    const err = h('p', { class: 'rc-error small', role: 'alert', 'data-rc': 'form-error' });
    const save = h('button', { type: 'submit', class: 'btn primary', 'data-rc': 'save' }, 'Save receipt');
    const cancel = h('button', { type: 'button', class: 'btn', 'data-rc': 'cancel', onclick: () => { store.cancel(); input.focus(); } }, 'Cancel');
    const title = h('h3', { class: 'rc-title', tabindex: '-1' });
    const el = h('form', { class: 'rc-form', 'data-rc': 'form', novalidate: true, 'aria-labelledby': `rc-title-${uid}` },
      h('div', { class: 'rc-form-head' }, title, chip),
      why,
      h('div', { class: 'rc-form-body' }, img, h('div', { class: 'rc-fields' }, vendor.el, date.el, total.el, tax.el, category.el, place.el)),
      tickRow, err, h('div', { class: 'rc-actions' }, save, cancel));
    title.id = `rc-title-${uid}`;
    el.addEventListener('submit', async (e) => {
      e.preventDefault(); e.stopPropagation();
      const ok = await store.save();
      if (ok) input.focus(); else if (store.draft) err.focus?.();
    });
    const show = (v, zero) => { const d = toDollars(v, { zero }); return d == null ? '' : d.toFixed(2); };
    function patchForm() {
      const d = store.draft; if (!d || d.key !== key) return;
      const f = store.fields(), reasons = store.reasons();
      title.textContent = d.mode === 'edit' ? 'Change this receipt' : 'New receipt';
      if (d.src && img.getAttribute('src') !== d.src) img.src = d.src;
      img.hidden = !d.src;
      const shown = { vendor: f.vendor, date: f.date ?? '', total: show(f.total, false), tax: show(f.tax, true), category: f.category ?? '' };
      for (const name of RECEIPT_FIELDS) {
        const c = controls[name];
        // A field the owner has touched is theirs: it is never written over, by the reader's answer or by a redraw.
        if (!Object.prototype.hasOwnProperty.call(d.edits, name) && document.activeElement !== c && c.value !== shown[name]) c.value = shown[name];
        c.disabled = d.saving;
      }
      const ps = store.places();
      const want = ['', ...ps.map((p) => p.id)].join('\n');
      if (placeEl.dataset.ids !== want) { placeEl.replaceChildren(h('option', { value: '' }, 'No place chosen'), ...ps.map((p) => h('option', { value: p.id }, p.title))); placeEl.dataset.ids = want; }
      placeEl.value = d.place_id ?? ''; placeEl.disabled = d.saving;
      place.el.hidden = !ps.length;
      const flagged = reasons.length > 0;
      chip.className = `chip${d.reading ? '' : flagged ? ' warn' : ''}`;
      chip.textContent = d.reading ? 'Reading…' : flagged ? 'Check this' : d.read ? (d.mode === 'edit' ? 'Read from the photo' : 'Suggested from the photo') : 'Typed by you';
      el.dataset.state = d.reading ? 'reading' : flagged && !d.checked ? 'check' : 'ok';
      const lines = [d.readNote, ...(d.reading ? ['Reading the receipt. You can start typing; what you type is kept.'] : []), ...(flagged ? [...reasons.map((r) => REASONS[r]), 'Compare every detail with the photo before you save.'] : []),
        ...(!d.reading && d.read && !flagged && d.mode === 'new' ? ['These details were read from the photo. Change anything that is not right.'] : [])].filter(Boolean);
      why.textContent = lines.join(' '); why.hidden = !lines.length;
      for (const [name, part] of [['total', total], ['date', date]]) {
        const missing = flagged && d.read && d.read[name] == null && !Object.prototype.hasOwnProperty.call(d.edits, name) && (d.mode === 'new' || f[name] == null);
        part.hint.textContent = missing ? 'Not read. Type it from the receipt.' : ''; part.hint.hidden = !missing;
      }
      const cat = controls.category.value;
      category.hint.textContent = cat && RECEIPT_CATEGORIES[cat] ? `${RECEIPT_CATEGORIES[cat].hint}.${d.read && d.read.category === cat ? ' Suggested from the photo: you or your accountant decide.' : ''}` : '';
      category.hint.hidden = !category.hint.textContent;
      tickRow.hidden = !flagged; tick.checked = d.checked; tick.disabled = d.saving;
      err.textContent = d.error; if (d.error) err.setAttribute('tabindex', '-1'); else err.removeAttribute('tabindex');
      save.disabled = d.saving; cancel.disabled = d.saving;
      save.textContent = d.saving ? 'Saving…' : d.mode === 'edit' ? 'Save changes' : 'Save receipt';
    }
    return { key, el, patch: patchForm, focus: () => title.focus({ preventScroll: false }) };
  }

  function row(r) {
    const check = needsCheck(r);
    const name = r.vendor || 'No vendor name';
    const about = `${name}, ${dayText(r.date)}`;
    const kids = [
      h('div', { class: 'rc-main' }, h('span', { class: 'rc-vendor', 'data-rc': 'vendor' }, name),
        h('span', { class: 'rc-meta small muted' }, [dayText(r.date), categoryLabel(r.category), r.place_id && r.place ? r.place : null].filter(Boolean).join(' · '))),
      h('span', { class: 'rc-amount', 'data-rc': 'amount' }, r.total == null ? 'No total' : dollars(r.total)),
      check ? h('span', { class: 'chip warn', 'data-rc': 'check' }, 'Check this') : null,
    ];
    if (confirming === r.id) {
      kids.push(h('span', { class: 'rc-confirm small', 'data-rc': 'confirm' }, 'Remove this receipt and its photo?'),
        h('button', { type: 'button', class: 'btn sm danger', 'data-rc': 'remove-yes', onclick: async () => { confirming = null; await store.remove(r.id); draw(); input.focus(); } }, 'Yes, remove'),
        h('button', { type: 'button', class: 'btn sm', 'data-rc': 'remove-no', onclick: () => { confirming = null; draw(); listSlot.querySelector(`[data-receipt="${r.id}"] [data-rc=remove]`)?.focus(); } }, 'Keep it'));
    } else {
      kids.push(h('button', { type: 'button', class: 'btn sm', 'data-rc': 'edit', 'aria-label': `${check ? 'Check' : 'Change'} ${about}`, disabled: !!store.draft, onclick: () => { if (store.edit(r.id)) form?.focus(); } }, check ? 'Check it' : 'Change'),
        h('button', { type: 'button', class: 'btn sm ghost danger', 'data-rc': 'remove', 'aria-label': `Remove ${about}`, onclick: () => { confirming = r.id; draw(); listSlot.querySelector(`[data-receipt="${r.id}"] [data-rc=remove-no]`)?.focus(); } }, 'Remove'));
    }
    return h('li', { class: 'rc-item', 'data-receipt': r.id, 'data-state': check ? 'check' : 'ok' }, kids);
  }

  function drawYear() {
    const { list, skipped } = store.info;
    if (list === 'idle' || (list === 'loading' && !store.receipts.length)) return [h('p', { class: 'small muted', 'data-rc': 'loading' }, 'Loading your receipts…')];
    const out = [];
    if (list === 'error') out.push(h('div', { class: 'rc-loaderr small', 'data-rc': 'load-error' }, h('span', {}, 'Your saved receipts could not be loaded.'), h('button', { type: 'button', class: 'btn sm', 'data-rc': 'retry', onclick: () => store.load() }, 'Try again')));
    const year = store.year, s = summarizeYear(store.receipts, year);
    const sel = h('select', { id: `rc-year-${uid}`, 'data-rc': 'year' }, store.years.map((y) => h('option', { value: y }, String(y))));
    sel.value = String(year);
    sel.addEventListener('change', () => { store.setYear(sel.value); listSlot.querySelector('[data-rc=year]')?.focus(); });
    out.push(h('div', { class: 'rc-head' }, h('div', { class: 'rc-yearpick' }, h('label', { for: sel.id }, 'Year'), sel),
      s.count ? h('button', { type: 'button', class: 'btn', 'data-rc': 'csv', onclick: () => { const f = store.csv(); saveFile(f.name, f.text); } }, 'Download the year as a spreadsheet (CSV)') : null));
    if (!s.count) out.push(h('p', { class: 'small muted', 'data-rc': 'empty' }, list === 'error' ? '' : `No receipts for ${year} yet.`));
    else {
      out.push(h('p', { class: 'rc-summary', 'data-rc': 'summary' }, `${year}: ${count(s.count, 'receipt')}, ${dollars(s.total)} in total.`));
      out.push(h('p', { class: `rc-tocheck small${s.toCheck ? ' warn' : ' muted'}`, 'data-rc': 'tocheck' },
        s.toCheck ? `${count(s.toCheck, 'receipt')} to check. Open each one and compare it with its photo.` : 'Nothing left to check.'));
      const table = (name, caption, first, rows) => h('table', { class: 'rc-totals', 'data-rc': name }, h('caption', {}, caption),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, first), h('th', { scope: 'col', class: 'num' }, 'Receipts'), h('th', { scope: 'col', class: 'num' }, 'Total'))),
        h('tbody', {}, rows.map((c) => h('tr', { 'data-key': c.key ?? '' }, h('th', { scope: 'row' }, c.label), h('td', { class: 'num' }, String(c.count)), h('td', { class: 'num' }, dollars(c.total))))),
        h('tfoot', {}, h('tr', {}, h('th', { scope: 'row' }, 'All'), h('td', { class: 'num' }, String(s.count)), h('td', { class: 'num' }, dollars(s.total)))));
      out.push(table('totals', `Totals by category, ${year}`, 'Category', s.byCategory.map((c) => ({ key: c.id, label: c.label, count: c.count, total: c.total }))));
      if (s.byPlace.some((p) => p.place_id)) out.push(table('places', `Totals by place, ${year}`, 'Place', s.byPlace.map((p) => ({ key: p.place_id, label: p.place, count: p.count, total: p.total }))));
    }
    const undated = store.receipts.filter((r) => yearOf(r) == null);
    if (undated.length) out.push(h('p', { class: 'small warn', 'data-rc': 'undated' }, `${count(undated.length, 'receipt has', 'receipts have')} no date, so ${undated.length === 1 ? 'it is' : 'they are'} in no year's total. Open ${undated.length === 1 ? 'it' : 'each one'} and add the date.`));
    if (skipped) out.push(h('p', { class: 'small warn', 'data-rc': 'skipped' }, `${count(skipped, 'saved receipt')} could not be read and ${skipped === 1 ? 'is' : 'are'} not shown.`));
    const rows = [...store.receipts.filter((r) => yearOf(r) === year).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.vendor.localeCompare(b.vendor, 'en')), ...undated];
    if (rows.length) out.push(h('ul', { class: 'rc-list', 'data-rc': 'list', 'aria-label': `Receipts for ${year}` }, rows.map(row)));
    return out;
  }

  function draw() {
    const d = store.draft;
    if (!d) { if (form) { formSlot.replaceChildren(); form = null; } }
    else if (!form || form.key !== d.key) { form = buildForm(d.key); formSlot.replaceChildren(form.el); form.patch(); form.focus(); }
    else form.patch();
    bar.hidden = !!d;
    readerLine.hidden = store.info.reader !== 'off' || !!d; readerLine.textContent = store.info.reader === 'off' ? READER_OFF : ''; // with a receipt open, the form says it itself
    if (store.info.note !== lastNote) { lastNote = store.info.note; if (lastNote) said = ''; }
    const msg = said || store.info.note;
    if (live.textContent !== msg) live.textContent = msg;
    if (confirming && !store.receipts.some((r) => r.id === confirming)) confirming = null;
    // The list is rebuilt, so a button in it that has the focus is found again by what it is.
    const a = document.activeElement, within = a && listSlot.contains(a) ? { id: a.closest('[data-receipt]')?.getAttribute('data-receipt'), rc: a.getAttribute('data-rc') } : null;
    listSlot.replaceChildren(...drawYear());
    if (within?.rc) (within.id ? listSlot.querySelector(`[data-receipt="${within.id}"] [data-rc="${within.rc}"]`) : listSlot.querySelector(`[data-rc="${within.rc}"]`))?.focus({ preventScroll: true });
  }
  const off = store.subscribe(draw);
  root.replaceChildren(h('div', { class: 'rc' }, bar, notes, readerLine, live, formSlot, listSlot));
  draw();
  if (store.info.list === 'idle') store.load();
  return { destroy() { off(); root.replaceChildren(); } };
}
