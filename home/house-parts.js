// The parts of the home page's lot drawing react to hover, focus and tap. Each shows its name and, only when core/data holds a
// published figure for it, that figure and who published it. No number is written here: all come from core/data/space-prices.js.
import { BENCHMARKS, FACILITY_FEES, PARKING_MONTHLY, PARKING_SOURCES } from '../core/data/space-prices.js';

export const NO_FIGURE = 'We check this for your address';

const usd = (n) => `$${n.toLocaleString('en-US')}`;
const range = (low, high, per) => `${low === high ? usd(low) : `${usd(low)} to ${usd(high)}`} ${per}`;
const agencies = (space) => [...new Set(FACILITY_FEES.filter((r) => r.space === space && r.region === 'LA').map((r) => r.agency))].join('; ');

function facility(bench, space, what) {
  return bench ? { figure: range(bench.low, bench.high, bench.per), what, source: agencies(space) } : {};
}
// monthly rates the general public pays today, with a confirmed date (the same rows the estimate trusts first)
function parking() {
  const rows = PARKING_MONTHLY.filter((r) => !PARKING_SOURCES[r[0]].limited && !PARKING_SOURCES[r[0]].unconfirmed);
  if (!rows.length) return {};
  const rates = rows.map((r) => r[5]);
  return { figure: range(Math.min(...rates), Math.max(...rates), 'a month'), what: 'Monthly parking at city-owned lots and garages in Los Angeles County. Not what a driveway earns.', source: [...new Set(rows.map((r) => PARKING_SOURCES[r[0]].publisher))].join('; ') };
}
function home() {
  const b = BENCHMARKS.nightLaCity;
  return b ? { figure: range(b.low, b.high, b.per), what: `${b.what}. Not what your home earns. City rules apply.`, source: b.sources.slice(0, 2).map((x) => x.text.split(':')[0]).join('; ') } : {};
}

export const PARTS = Object.freeze([
  { id: 'lot', name: 'Lot' },
  { id: 'backyard', name: 'Backyard', ...facility(BENCHMARKS.events, 'yard', 'What public parks in Los Angeles County charge to reserve an outdoor area. Not what a backyard earns.') },
  { id: 'pool', name: 'Pool', ...facility(BENCHMARKS.pool, 'pool', 'What public pools in Los Angeles County charge, staff costs extra. Not what a home pool earns.') },
  { id: 'home', name: 'Home', ...home() },
  { id: 'front-yard', name: 'Front yard' },
  { id: 'driveway', name: 'Driveway', ...parking() },
]);

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  n.className = cls;
  if (text) n.textContent = text;
  return n;
};

function mount(img) {
  const box = el('div', 'hp');
  const stage = el('div', 'hp-stage');
  const labels = el('div', 'hp-labels');
  labels.setAttribute('aria-live', 'polite');
  const hint = el('p', 'hp-hint', 'Point at or tap a part of the drawing.');
  labels.append(hint);
  const group = el('div', 'hp-parts');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Parts of the example lot');
  const items = [];
  const show = (id) => {
    hint.hidden = Boolean(id);
    for (const it of items) {
      const on = it.id === id;
      if (it.label.hidden === on) it.label.hidden = !on; // unchanged labels stay put, so they are not read twice
      it.button.setAttribute('aria-pressed', String(on));
    }
  };
  for (const part of PARTS) {
    const button = el('button', `hp-part hp-${part.id}`);
    button.type = 'button';
    button.setAttribute('aria-label', part.name);
    button.setAttribute('aria-describedby', `hp-label-${part.id}`);
    button.setAttribute('aria-pressed', 'false');
    const label = el('div', 'hp-label');
    label.id = `hp-label-${part.id}`;
    label.hidden = true;
    label.append(el('p', 'hp-name', part.name));
    if (part.figure) label.append(el('p', 'hp-figure', part.figure), el('p', 'hp-what', part.what), el('p', 'hp-source', `Source: ${part.source}`));
    else label.append(el('p', 'hp-what', NO_FIGURE));
    for (const type of ['pointerenter', 'focus', 'click']) button.addEventListener(type, () => show(part.id));
    items.push({ id: part.id, button, label });
    group.append(button);
    labels.append(label);
  }
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') show(null); });
  img.replaceWith(box);
  stage.append(img, group);
  box.append(stage, labels);
}

const drawing = document.querySelector('img.home-lot-map');
if (drawing) mount(drawing);
