// Host Console, Money: a look at one Airbnb "Paid" transactions export. Kept only in this element: nothing is uploaded or
// saved. File names and cells are drawn as text, never as markup.
import { readAirbnbBytes, addAirbnbFile, summarizeAirbnb, MAX_AIRBNB_BYTES, TOTALS } from '../core/airbnb-earnings.js';

function h(tag, text = '', cls = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
const note = (text) => h('p', text, 'small muted');
const usd = (cents) => (cents == null ? 'Not in file' : (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' }));
const monthName = (m) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const HEADS = { gross: 'Gross earnings', serviceFee: 'Airbnb service fees', net: 'Net earnings', cleaning: 'Cleaning fees', pet: 'Pet fees', tax: 'Tax Airbnb remitted' };

function table(name, first, heads, rows) {
  const wrap = h('div'), t = h('table', '', 'small');
  wrap.style.overflowX = 'auto';
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', name);
  t.dataset.airbnbTable = name;
  t.style.width = '100%';
  const head = t.createTHead().insertRow();
  for (const text of [first, ...heads]) { const th = h('th', text); th.style.textAlign = 'left'; head.append(th); }
  const body = t.createTBody();
  for (const cells of rows) {
    const tr = body.insertRow();
    for (const [i, text] of cells.entries()) {
      const td = h('td', text);
      td.style.padding = '3px 10px 3px 0';
      if (i) td.style.whiteSpace = 'nowrap'; else td.style.minWidth = '9em';
      tr.append(td);
    }
  }
  wrap.append(t);
  return [h('h4', name), wrap];
}
const totalsRow = (label, totals) => [label, ...TOTALS.map(([k]) => usd(totals[k]))];

function draw(out, loaded, importedOn) {
  out.replaceChildren();
  if (!loaded) return;
  const s = summarizeAirbnb(loaded);
  const label = h('div', `Imported from an Airbnb file on ${importedOn} — not synced`, 'callout warn small');
  label.dataset.airbnbLabel = '';
  out.append(label);
  if (!s.safe) { out.append(note('These totals are too large to add up safely, so none are shown.')); return; }
  out.append(note(`${s.earningRows} earnings rows and ${s.payoutRows} payout rows, dated ${s.from} to ${s.to}. These figures are not added to the totals from your own entries above.`),
    note('Each row is counted in the month of its Date column: the day Airbnb sent the transaction, not the night of the stay.'));

  const check = h('div', '', 'card flat');
  check.dataset.airbnbReconcile = '';
  check.append(h('h4', 'Earned compared with paid out'),
    h('p', `Earned (reservation, adjustment and resolution rows): ${usd(s.earned)}`, 'small'),
    h('p', `Paid out (payout rows): ${usd(s.paidOut)}`, 'small'),
    h('p', `Difference (earned less paid out): ${usd(s.difference)}`, 'small'),
    note(s.difference === 0 ? 'The two add up to the same amount in this file.'
      : 'A difference is usually timing: money earned near one end of the date range is paid out on the other side of it. This file alone cannot confirm that, so compare it with your bank statements.'));
  if (s.fastPayFee) check.append(note(`The file also lists fast pay fees of ${usd(s.fastPayFee)}.`));
  out.append(check);

  out.append(...table('By month', 'Month', TOTALS.map(([k]) => HEADS[k]), [...s.byMonth.map(([m, t]) => totalsRow(monthName(m), t)), totalsRow('All months', s.total)]),
    ...table('By listing', 'Listing', TOTALS.map(([k]) => HEADS[k]), s.byListing.map(([name, t]) => totalsRow(name || 'No listing named', t))),
    ...table('Bank payouts by month', 'Month', ['Paid out'], [...s.payoutsByMonth.map(([m, v]) => [monthName(m), usd(v)]), ['All months', usd(s.paidOut)]]),
    note('Net earnings is the file\'s Amount column. Adjustment rows carry no gross earnings figure, so gross less service fees need not equal net. Cleaning fees, pet fees and tax are shown as the file lists them and are not added to any other column.'));
  if (s.mismatches) out.append(h('div', `On ${s.mismatches} reservation rows, Amount is not gross earnings less the service fee. Check those in Airbnb.`, 'callout warn small'));
  if (s.rounding) out.append(note(`On ${s.rounding} reservation rows, Amount is one cent away from gross earnings less the service fee (rounding in the file). Amount is shown as written.`));
  if (s.repeats) out.append(h('div', `${s.repeats} rows are exact repeats of another row in the same file. Airbnb listed each one, so each is counted. Check them in Airbnb.`, 'callout warn small'));
}

export function airbnbImportPanel() {
  const panel = h('section', '', 'card stack');
  panel.dataset.airbnbImport = '';
  panel.style.marginTop = '14px';
  panel.style.overflowWrap = 'anywhere';
  const field = h('label', 'Airbnb "Paid" transactions export (.csv)', 'f'), input = h('input');
  input.type = 'file';
  input.accept = '.csv,text/csv';
  field.append(input, h('span', 'Only this Airbnb export is read, in USD, with all columns ticked. Choose one file at a time, up to 5 MB.', 'tiny muted'));
  const clear = h('button', 'Clear import', 'btn sm');
  clear.type = 'button';
  clear.hidden = true;
  const status = h('div', '', 'small'), out = h('div', '', 'stack');
  status.setAttribute('role', 'status');
  panel.append(h('h3', 'Look at an Airbnb earnings file'),
    note('The file is read in this browser. Nothing is uploaded or saved, and it is gone when you reload or sign out.'),
    field, status, clear, out);

  let loaded = null, importedOn = '', generation = 0;
  const say = (text, bad = false) => { status.replaceChildren(text ? h('div', text, bad ? 'callout bad small' : 'small muted') : ''); };
  const reset = () => { generation++; loaded = null; input.value = ''; say(''); clear.hidden = true; draw(out, null); };
  clear.addEventListener('click', () => { reset(); input.focus(); });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const mine = ++generation;
    say('Reading the file…');
    let result;
    try {
      // Size is checked before the file is read into memory.
      result = file.size > MAX_AIRBNB_BYTES ? readAirbnbBytes({ byteLength: file.size }) : readAirbnbBytes(await file.arrayBuffer());
      if (result.ok) result = addAirbnbFile(loaded, result);
    } catch { result = { ok: false, reason: 'This file could not be read. Nothing from it was counted.' }; }
    if (mine !== generation) return;
    input.value = '';
    if (!result.ok) {
      say(`File refused. ${result.reason}${loaded ? ' The figures below are from the earlier import only.' : ''}`, true);
      return;
    }
    loaded = result;
    importedOn = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    clear.hidden = false;
    say(result.already ? `Added ${result.added} rows. ${result.already} rows were already loaded and were not counted again.` : `Added ${result.added} rows.`);
    draw(out, loaded, importedOn);
  });
  return { root: panel, reset };
}
