// Host Console: the first visit in 3 steps (add a place, name its spaces, connect a calendar).
// It reads the page's own state (S) after each redraw and asks the server for nothing. Each button opens a screen the page
// already has, through the page's own functions (render, firstPlace, addDialog, addSpaceDialog, addSiteDialog, loadMods).
// No host text is put into the markup: every word here is fixed.
/* global S, render, firstPlace, addDialog, addSpaceDialog, addSiteDialog, loadMods */

const HIDDEN_KEY = 'everyspace.firstVisitHidden';
const TABS = ['today', 'places']; // the card sits at the top of these two

const app = document.getElementById('app');
const mount = document.getElementById('first-visit');
let hidden = false;
try { hidden = localStorage.getItem(HIDDEN_KEY) === '1'; } catch { /* storage off: the card comes back next visit */ }
let drawn = '';
let focused = null; // the step (or 'hide') that had the keyboard before a redraw took the card away

const liveListing = (l) => ['pending', 'live'].includes(l.status);
const hasImport = (l) => S.imports.some((i) => i.space_id === l.space_id && i.channel === l.channel);

function steps() {
  const place = S.properties.length > 0;
  const space = S.spaces.length > 0;
  const calendar = S.imports.length > 0;
  return [
    { id: 'place', done: place, title: 'Add your place', text: 'Start with the address.', button: place ? 'Add another place' : 'Add place' },
    { id: 'spaces', done: space, title: 'Name its spaces', text: 'A room, the pool, parking.', button: space ? 'See spaces' : 'Name spaces' },
    { id: 'calendar', done: calendar, title: 'Connect a calendar', text: 'So dates are not booked twice.', button: calendar ? 'See calendars' : 'Connect calendar' },
  ];
}

function showListings() { S.tab = 'places'; render(); window.scrollTo(0, 0); }

async function go(id) {
  const [place, spaces] = steps();
  if (id === 'place') { if (place.done) addDialog(); else firstPlace(); return; }
  if (!place.done) { firstPlace(); return; } // nothing to name or connect without a place
  if (id === 'spaces') { if (spaces.done) showListings(); else addSpaceDialog(S.properties[0].id); return; }
  if (!spaces.done) { addSpaceDialog(S.properties[0].id); return; }
  if (S.imports.length) { showListings(); return; }
  const listing = S.listings.find((l) => liveListing(l) && !hasImport(l));
  if (!listing) { addSiteDialog(S.spaces[0].id); return; } // no site yet: say where it is listed first
  // The page redraws once when its helper modules arrive, which would empty the link box: wait for that first.
  await loadMods();
  S.tab = 'places'; S.openSpace = listing.space_id; render();
  const card = document.getElementById(`space-${listing.space_id}`);
  card?.scrollIntoView({ block: 'start' });
  [...(card?.querySelectorAll('form[data-form="import"]') ?? [])].find((f) => f.dataset.channel === listing.channel)?.querySelector('input')?.focus();
}

function html(list) {
  const next = list.findIndex((s) => !s.done);
  const rows = list.map((s, n) => {
    const state = s.done ? 'done' : n === next ? 'next' : 'later';
    const word = { done: 'Done', next: 'Next', later: 'Later' }[state];
    return `<li class="fv-step" data-step="${s.id}" data-state="${state}"${state === 'next' ? ' aria-current="step"' : ''}>
      <p class="fv-state"><span aria-hidden="true">${s.done ? '✓' : n + 1}</span> ${word}</p>
      <h3>${s.title}</h3><p class="fv-text">${s.text}</p>
      <button type="button" class="btn${state === 'next' ? ' primary' : ''}" data-fv="${s.id}">${s.button}</button></li>`;
  }).join('');
  return `<section class="card fv" aria-labelledby="fv-h">
    <div class="fv-head"><h2 id="fv-h">Get started in 3 steps</h2><button type="button" class="btn ghost fv-hide" data-fv="hide" aria-label="Hide these steps">Hide</button></div>
    <ol class="fv-steps">${rows}</ol></section>`;
}

function update() {
  const wrap = app.querySelector('main > .wrap');
  const list = !hidden && S.user && S.ready && !S.recovering && TABS.includes(S.tab) ? steps() : null;
  if (!wrap || !list || list.every((s) => s.done)) {
    if (mount.isConnected) mount.remove();
    return;
  }
  const next = html(list);
  if (next !== drawn) { drawn = next; mount.innerHTML = next; }
  if (mount.parentElement !== wrap || wrap.firstElementChild !== mount) {
    wrap.prepend(mount);
    mount.hidden = false;
    if (focused && document.activeElement === document.body) mount.querySelector(`[data-fv="${focused}"]`)?.focus({ preventScroll: true });
  }
}

mount.addEventListener('focusin', (e) => { focused = e.target.dataset.fv ?? null; });
document.addEventListener('focusin', (e) => { if (!mount.contains(e.target)) focused = null; });
mount.addEventListener('click', (e) => {
  const id = e.target.closest('[data-fv]')?.dataset.fv;
  if (!id) return;
  focused = null;
  if (id !== 'hide') { go(id); return; }
  hidden = true;
  try { localStorage.setItem(HIDDEN_KEY, '1'); } catch { /* storage off: hidden until the page is reloaded */ }
  update();
  const title = app.querySelector('main h1'); // the keyboard goes to the page's title, not back to the very top
  if (title) { title.tabIndex = -1; title.focus(); }
});
new MutationObserver(update).observe(app, { childList: true, subtree: true });
update();
