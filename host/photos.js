// Host Console: photos for a place. The host picks photos; each one is shrunk in the page and (when the photo-tag function is
// switched on) a model suggests what it shows ("Backyard"). The owner's choice always wins. A photo is then put on the space it
// helps, and the panel says which helpful shots are still missing and which spaces the photos show that are not added yet
// (a photo of a pool offers "Add Pool", which is how a pool ends up suggested for Swimply).
//
// State lives in a store, not in the DOM, so the page can redraw around the panel without losing a photo.
// Everything shown is inserted as text. Nothing here talks to the network itself: `classify` and `shrink` are passed in.
import { measurePixels, issuesFromMeasure, sameShot, MEASURE_SIDE_PX } from '../core/photo-measure.js';
import { PHOTO_LABELS, PHOTO_LABEL_IDS, PHOTO_ISSUES, PHOTO_ISSUE_IDS, PAGE_ISSUE_IDS, SMALL_SIDE_PX, normalizeTag, effectiveLabel, needsReview, photoCoverage, spacesSeenInPhotos, bestSpaceFor, labelName, isPhotoLabel, SURE_ENOUGH } from '../core/photo-tags.js';

export const MAX_PHOTOS = 30;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const BATCH = 6;
const HEIF_TYPES = ['image/heic', 'image/heif'];
const TYPES = ['image/jpeg', 'image/png', 'image/webp', ...HEIF_TYPES];
const ACCEPT = [...TYPES, '.heic', '.heif'].join(',');
const formatRefusal = (file) => `${file.name}: use a JPEG, PNG or WebP photo`;

/**
 * A shrunk copy of a photo for the model: longest side 1024 px, JPEG. Runs in the browser.
 * @param {Blob} file
 * Also measures the pixels (brightness, focus, a fingerprint): free, and nothing leaves the page for it.
 * @returns {Promise<{media_type: 'image/jpeg', data: string, width: number, height: number, measure: ReturnType<typeof measurePixels>}>} width and height are the original's
 */
export async function shrinkInBrowser(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const width = bmp.width, height = bmp.height;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale)); canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  let measure = null;
  try {
    const ms = Math.min(1, MEASURE_SIDE_PX / Math.max(width, height));
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(width * ms)); small.height = Math.max(1, Math.round(height * ms));
    const sx = small.getContext('2d', { willReadFrequently: true });
    sx.drawImage(bmp, 0, 0, small.width, small.height);
    measure = measurePixels(sx.getImageData(0, 0, small.width, small.height));
  } catch { measure = null; } // a photo that cannot be measured is simply not judged
  bmp.close?.();
  const url = canvas.toDataURL('image/jpeg', 0.8);
  const data = url.slice(url.indexOf(',') + 1);
  if (!data) throw new Error('empty');
  return { media_type: 'image/jpeg', data, width, height, measure };
}

/** SHA-256 of a string as hex, or null where the browser has no crypto.subtle (plain http). @param {string} text */
export async function digestInBrowser(text) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}

/**
 * What a model said about a photo, remembered in this browser by the photo's own digest, so adding the same photo again
 * (photos are not saved to the account yet, so a reload means adding them again) is not sent or paid for twice.
 * @param {Storage | null} [storage]
 */
export function localTagCache(storage, key = 'everyspace.phototags', max = 300) {
  const st = storage === undefined ? (() => { try { return window.localStorage; } catch { return null; } })() : storage;
  const load = () => { try { const v = JSON.parse(st?.getItem(key) ?? '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  return {
    get(k) { const v = load()[k]; return v && typeof v === 'object' ? v : null; },
    set(k, v) {
      try {
        const all = load(); delete all[k]; all[k] = v;
        const keys = Object.keys(all); for (const old of keys.slice(0, Math.max(0, keys.length - max))) delete all[old];
        st?.setItem(key, JSON.stringify(all));
      } catch { /* storage full or switched off: the photo is simply read again next time */ }
    },
  };
}

/**
 * @typedef {{id: string, name: string, src: string, space_id: string | null, ai_label: string | null, ai_confidence: number | null,
 *   owner_label: string | null, caption: string, status: 'reading' | 'ready' | 'manual', features: string[], issues: string[],
 *   hash: string | null, pageIssues: string[]}} Photo
 * @typedef {{unavailable?: boolean, error?: string, tags?: Array<{id: string, label: string, confidence: number, caption: string, features?: string[], issues?: string[]}>}} ClassifyResult
 * @param {{
 *   spaces: () => Array<{id: string, category: string, title: string}>,
 *   classify?: (images: Array<{id: string, media_type: string, data: string}>) => Promise<ClassifyResult>,
 *   shrink?: (file: Blob) => Promise<{media_type: string, data: string, width?: number, height?: number, measure?: ReturnType<typeof measurePixels>}>,
 *   digest?: (text: string) => Promise<string | null>, cache?: {get(k: string): any, set(k: string, v: any): void} | null,
 *   makeUrl?: (file: Blob) => string, freeUrl?: (url: string) => void,
 * }} deps
 */
export function createPhotoStore(deps) {
  /** @type {Photo[]} */ let items = [];
  const listeners = new Set();
  // `sent` and `reused` count photos: how many went to the model, and how many did not need to (seen before, or the same shot twice).
  const info = { ai: /** @type {'unknown' | 'on' | 'off'} */ ('unknown'), note: '', sent: 0, reused: 0 };
  const digest = deps.digest ?? digestInBrowser;
  const cache = deps.cache === undefined ? localTagCache() : deps.cache;
  const ordered = (ids) => PHOTO_ISSUE_IDS.filter((id) => ids.includes(id));
  /** Put a model's answer (fresh, remembered, or borrowed from the same shot) on a photo. Size and duplicates stay the page's call. */
  const applyTag = (id, raw) => {
    const cur = items.find((x) => x.id === id);
    if (!cur) return; // removed while it was being read
    const t = normalizeTag(raw, 'ai');
    const sure = t.confidence >= SURE_ENOUGH;
    patch(id, { ai_label: t.label, ai_confidence: t.confidence, caption: t.caption, status: 'ready', features: t.features,
      issues: ordered([...t.issues, ...cur.pageIssues.filter((x) => PAGE_ISSUE_IDS.includes(x))]),
      space_id: cur.space_id ?? (sure ? bestSpaceFor(t.label, deps.spaces()) : null) });
  };
  const rawOf = (x) => ({ label: x.ai_label, confidence: x.ai_confidence, caption: x.caption, features: x.features, issues: x.issues });
  let seq = 0, generation = 0;
  const notify = () => { for (const f of [...listeners]) f(); };
  const shrink = deps.shrink ?? shrinkInBrowser;
  const makeUrl = deps.makeUrl ?? ((f) => URL.createObjectURL(f));
  const freeUrl = deps.freeUrl ?? ((u) => { try { URL.revokeObjectURL(u); } catch { /* already gone */ } });
  const patch = (id, p) => { items = items.map((x) => (x.id === id ? { ...x, ...p } : x)); };

  async function read(batch) {
    const sent = []; /** @type {Array<{id: string, twin: string}>} */ const borrow = [];
    for (const { id, file, prepared } of batch) {
      try {
        const { media_type, data, width, height, measure } = prepared ?? await shrink(file);
        // What the page can tell by itself, for free and whether or not labels are switched on: size, darkness, focus, repeats.
        const m = measure ?? null;
        const twin = m ? items.find((x) => x.id !== id && sameShot(x.hash, m.hash)) : null;
        const page = ordered([...issuesFromMeasure(m), ...(Number.isFinite(width) && Number.isFinite(height) && Math.max(width, height) < SMALL_SIDE_PX ? ['small'] : []), ...(twin ? ['duplicate'] : [])]);
        patch(id, { hash: m?.hash ?? null, pageIssues: page, issues: page });
        // Only what the page cannot tell goes to the model, and never the same photo twice.
        const key = m && cache ? await digest(data) : null;
        const known = key ? cache.get(key) : null;
        if (known) { applyTag(id, known); info.reused++; }
        else if (twin && twin.ai_label) { applyTag(id, rawOf(twin)); info.reused++; }
        else if (twin && sent.some((x) => x.id === twin.id)) borrow.push({ id, twin: twin.id });
        else sent.push({ id, media_type, data, key });
      } catch { patch(id, { status: 'manual' }); } // a photo the browser cannot decode is labelled by hand
    }
    notify();
    if (!sent.length) return;
    const waiting = [...sent.map((x) => x.id), ...borrow.map((x) => x.id)];
    sent.forEach((x) => { x.send = { id: x.id, media_type: x.media_type, data: x.data }; });
    let out;
    if (typeof deps.classify !== 'function') out = { unavailable: true };
    else { try { out = await deps.classify(sent.map((x) => x.send)); } catch { out = { error: 'The labels could not be read.' }; } }
    if (out?.unavailable) { info.ai = 'off'; info.note = ''; for (const id of waiting) patch(id, { status: 'manual' }); return notify(); }
    if (out?.error || !Array.isArray(out?.tags)) { info.note = out?.error || 'The labels could not be read. Choose what each photo shows.'; for (const id of waiting) patch(id, { status: 'manual' }); return notify(); }
    info.ai = 'on'; info.note = ''; info.sent += sent.length;
    const byId = new Map(out.tags.map((t) => [t?.id, t]));
    for (const s of sent) {
      const raw = byId.get(s.id);
      applyTag(s.id, raw);
      // Remember only a real answer: an unreadable one is asked again next time.
      if (s.key && cache && isPhotoLabel(raw?.label)) { const t = normalizeTag(raw, 'ai'); cache.set(s.key, { label: t.label, confidence: t.confidence, caption: t.caption, features: t.features, issues: t.issues }); }
    }
    for (const b of borrow) { const twin = items.find((x) => x.id === b.twin); if (twin?.ai_label) { applyTag(b.id, rawOf(twin)); info.reused++; } else patch(b.id, { status: 'manual' }); }
    notify();
  }

  return {
    get items() { return items; },
    info,
    subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
    /** @param {Iterable<File>} files @returns {Promise<{added: number, refused: string[]}>} */
    async addFiles(files) {
      const refused = [];
      const current = generation;
      /** @type {Array<{id: string, file: Blob, prepared?: Awaited<ReturnType<typeof shrink>>}>} */ const batch = [];
      for (const file of files) {
        if (items.length >= MAX_PHOTOS) { refused.push(`${file.name}: a place holds up to ${MAX_PHOTOS} photos`); continue; }
        if (!TYPES.includes(file.type)) { refused.push(formatRefusal(file)); continue; }
        if (file.size > MAX_FILE_BYTES) { refused.push(`${file.name}: larger than 20 MB`); continue; }
        let prepared;
        if (HEIF_TYPES.includes(file.type)) {
          // Check the browser's decoder before taking a slot. Reuse that JPEG for the batch.
          try { prepared = await shrink(file); } catch { refused.push(formatRefusal(file)); }
          if (current !== generation) return { added: 0, refused };
          if (!prepared) continue;
          if (items.length >= MAX_PHOTOS) { refused.push(`${file.name}: a place holds up to ${MAX_PHOTOS} photos`); continue; }
        }
        const id = `ph${++seq}`;
        items = [...items, { id, name: String(file.name ?? 'photo').slice(0, 80), src: makeUrl(file), space_id: null, ai_label: null, ai_confidence: null, owner_label: null, caption: '', status: 'reading', features: [], issues: [], hash: null, pageIssues: [] }];
        batch.push({ id, file, prepared });
      }
      notify();
      const chunks = []; for (let i = 0; i < batch.length; i += BATCH) chunks.push(batch.slice(i, i + BATCH));
      for (const c of chunks) await read(c);
      return { added: batch.length, refused };
    },
    /** The owner's choice. An empty label clears it (the model's guess, if any, is used again). */
    setLabel(id, label) {
      const cur = items.find((x) => x.id === id); if (!cur) return;
      const owner = isPhotoLabel(label) ? label : null;
      patch(id, { owner_label: owner, status: cur.status === 'reading' ? 'reading' : 'ready',
        space_id: cur.space_id ?? (owner ? bestSpaceFor(owner, deps.spaces()) : null) });
      notify();
    },
    setSpace(id, spaceId) {
      if (spaceId && !deps.spaces().some((s) => s.id === spaceId)) return;
      patch(id, { space_id: spaceId || null }); notify();
    },
    remove(id) { const cur = items.find((x) => x.id === id); if (cur) freeUrl(cur.src); items = items.filter((x) => x.id !== id); notify(); },
    destroy() { generation++; for (const x of items) freeUrl(x.src); items = []; listeners.clear(); },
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

/**
 * @param {HTMLElement} root
 * @param {ReturnType<typeof createPhotoStore>} store
 * @param {{ spaces: () => Array<{id: string, category: string, title: string}>, kindNames?: Record<string, string>, onAddSpace?: (category: string) => void, cloud?: boolean,
 *   compare?: (photos: Photo[]) => null | {heading: string, note?: string | null, seen: string[], owned?: Array<{key: string, label: string, headline: string}>,
 *     items: Array<{key: string, label: string, headline: string, dollars: string | null}>, notClear: string | null, caveat: string, source: string} }} deps
 *   `compare` gives what comparable listings ask for amenities the place does not have yet (core/value-cards.js), or null when nothing can be said.
 * @returns {{destroy(): void}}
 */
export function mountPhotos(root, store, deps) {
  const kindNames = deps.kindNames ?? {};
  const live = h('p', { class: 'ph-status', role: 'status', 'aria-live': 'polite' });
  const grid = h('ul', { class: 'ph-grid', 'aria-label': 'Your photos' });
  const advice = h('div', { class: 'ph-advice' });
  const input = h('input', { type: 'file', class: 'ph-file', accept: ACCEPT, multiple: true, id: `ph-file-${Math.random().toString(36).slice(2, 8)}`, 'data-ph': 'file' });
  input.addEventListener('change', async () => {
    const files = [...(input.files ?? [])]; input.value = '';
    if (!files.length) return;
    live.textContent = `Reading ${files.length} photo${files.length === 1 ? '' : 's'}…`;
    const { added, refused } = await store.addFiles(files);
    live.textContent = [added ? `Added ${added} photo${added === 1 ? '' : 's'}.` : '', ...refused].filter(Boolean).join(' ');
  });
  const pick = h('label', { class: 'btn primary ph-pick', for: input.id }, 'Choose photos');
  const notes = [
    h('p', { class: 'ph-note tiny muted', 'data-ph': 'privacy' }, 'To suggest what each photo shows, Everyspace sends a smaller copy to Claude. It is not kept. You can change any label.'),
    deps.cloud ? null : h('p', { class: 'ph-note small', 'data-ph': 'local', role: 'note' }, h('b', {}, 'Not saved: kept on this device only. '), 'Photos stay on this page until you leave or reload it. Everyspace does not store them in your account yet, so keep your originals and add them again next time.'),
  ];
  const aiLine = h('p', { class: 'ph-note tiny muted', 'data-ph': 'ai', hidden: true });

  function tile(p) {
    const spaces = deps.spaces();
    const label = effectiveLabel(p);
    const review = p.status !== 'reading' && needsReview(p);
    const select = h('select', { class: 'ph-label', 'aria-label': `What is ${p.name}?`, 'data-ph': 'label' },
      h('option', { value: '' }, label ? `${labelName(label)}${p.owner_label ? '' : ' (suggested)'}` : 'What is this?'),
      PHOTO_LABEL_IDS.map((id) => h('option', { value: id, selected: p.owner_label === id }, PHOTO_LABELS[id].label)));
    select.value = p.owner_label ?? '';
    select.addEventListener('change', () => store.setLabel(p.id, select.value));
    const kids = [
      h('img', { src: p.src, alt: p.caption || (label ? `${labelName(label)}: ${p.name}` : p.name), loading: 'lazy' }),
      p.status === 'reading' ? h('span', { class: 'chip', 'data-ph': 'badge' }, 'Reading…')
        : p.owner_label ? h('span', { class: 'chip ok', 'data-ph': 'badge' }, 'You chose this')
        : label && !review ? h('span', { class: 'chip', 'data-ph': 'badge' }, `Suggested: ${labelName(label)}`)
        : h('span', { class: 'chip warn', 'data-ph': 'badge' }, label ? 'Check this one' : 'Choose a label'),
      select,
    ];
    if (p.issues.length) {
      kids.push(h('p', { class: 'ph-issue tiny', 'data-ph': 'issue' }, p.issues.map((id) => `${PHOTO_ISSUES[id].label}. ${PHOTO_ISSUES[id].fix}`).join(' ')));
    }
    if (spaces.length > 1) {
      const sp = h('select', { class: 'ph-space', 'aria-label': `Which space is ${p.name} for?`, 'data-ph': 'space' },
        h('option', { value: '' }, 'All spaces'), spaces.map((s) => h('option', { value: s.id }, s.title)));
      sp.value = p.space_id ?? '';
      sp.addEventListener('change', () => store.setSpace(p.id, sp.value));
      kids.push(sp);
    }
    kids.push(h('button', { type: 'button', class: 'btn sm ghost', 'data-ph': 'remove', 'aria-label': `Remove ${p.name}`, onclick: () => store.remove(p.id) }, 'Remove'));
    return h('li', { class: 'ph-tile', 'data-photo': p.id, 'data-state': p.status === 'reading' ? 'reading' : review ? 'review' : 'ok' }, kids);
  }

  function draw() {
    const items = store.items, spaces = deps.spaces();
    grid.replaceChildren(...items.map(tile));
    grid.hidden = !items.length;
    aiLine.hidden = !(store.info.ai === 'off' || store.info.note);
    aiLine.textContent = store.info.note || (store.info.ai === 'off' ? "Automatic labels aren't switched on yet. Choose what each photo shows." : '');
    const out = [];
    const seen = spacesSeenInPhotos(items, spaces);
    for (const s of seen) {
      const name = kindNames[s.category] ?? s.category;
      out.push(h('div', { class: 'ph-seen', 'data-ph': 'seen', 'data-kind': s.category },
        h('span', {}, `Your photos show a ${labelName(s.label).toLowerCase()}. Add it as a space to see where it could be listed.`),
        deps.onAddSpace ? h('button', { type: 'button', class: 'btn sm primary', onclick: () => deps.onAddSpace(s.category) }, `Add ${name}`) : null));
    }
    const missing = spaces.map((sp) => ({ sp, m: photoCoverage(sp.category, sp.id, items).missing })).filter((x) => x.m.length);
    if (items.length && missing.length) {
      out.push(h('div', { class: 'ph-missing', 'data-ph': 'missing' }, h('b', {}, 'Photos that would help'),
        h('ul', {}, missing.map(({ sp, m }) => h('li', {}, `${sp.title}: ${m.map((id) => PHOTO_LABELS[id].label.toLowerCase()).join(', ')}`)))));
    }
    let cmp = null;
    try { cmp = items.length && typeof deps.compare === 'function' ? deps.compare(items) : null; } catch { cmp = null; }
    if (cmp && (cmp.items.length || cmp.notClear || cmp.owned?.length)) {
      out.push(h('div', { class: 'ph-compare', 'data-ph': 'compare' }, h('b', {}, cmp.heading),
        cmp.note ? h('p', { class: 'tiny muted', 'data-ph': 'compare-note' }, cmp.note) : null,
        cmp.owned?.length ? h('div', { 'data-ph': 'compare-owned' }, h('p', { class: 'small' }, h('strong', {}, 'You already have')),
          h('ul', {}, cmp.owned.map((c) => h('li', { 'data-feature': c.key }, h('strong', {}, c.label), h('div', {}, `${c.headline} Put a photo of it among your first few.`))))) : null,
        cmp.items.length ? h('p', { class: 'small' }, h('strong', {}, 'Not there yet')) : null,
        cmp.seen.length ? h('p', { class: 'small', 'data-ph': 'compare-seen' }, `Your photos already show: ${cmp.seen.join(', ').toLowerCase()}. Those are left out below.`) : null,
        cmp.items.length ? h('ul', {}, cmp.items.map((c) => h('li', { 'data-feature': c.key }, h('strong', {}, c.label), h('div', {}, c.headline), c.dollars ? h('div', {}, c.dollars) : null))) : null,
        cmp.notClear ? h('p', { class: 'small', 'data-ph': 'compare-notclear' }, cmp.notClear) : null,
        h('p', { class: 'tiny muted' }, `${cmp.caveat} Rates are Airbnb asking prices, not what guests paid. Source: ${cmp.source}.`)));
    }
    advice.replaceChildren(...out);
  }
  const off = store.subscribe(draw);
  root.replaceChildren(h('div', { class: 'ph' }, h('div', { class: 'ph-bar' }, pick, input), ...notes, aiLine, live, grid, advice));
  draw();
  return { destroy() { off(); root.replaceChildren(); } };
}
