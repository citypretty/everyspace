// The page behind "Change or cancel" in our emails: see the call, cancel it, or pick another time. The link's key arrives through
// manage-token.js, lives in memory only and is sent to nobody but the booking function (contract v1: manage_get, manage_cancel, manage_rebook).
import { api, contactEmail, isOpen } from './api.js';
import { detectZone, esc, mail, timesList, when, zonePicker } from './times.js';

const box = document.getElementById('manage');
const live = document.querySelector('.bk-live');
const { token = '', rebook = false } = window.__esManage ?? {};
delete window.__esManage;

const S = { token, tz: detectZone(), view: 'loading', call: null, slots: null, loading: false, picked: null, notice: '', busy: false, retry: null, seq: 0 };

const STATUS = {
  requested: ['We have your request.', 'We confirm by email.'],
  accepted: ['Your call is confirmed.', 'The video link is in your confirmation email.'],
  cancelled: ['This call is cancelled.', 'You can book a new one any time.'],
  declined: ['We could not take this time.', ''],
  expired: ['This request ran out before we could answer.', 'Sorry about that.'],
  done: ['This call has taken place.', ''],
  no_show: ['This call has passed.', ''],
};
const button = (what, label, primary = false) => `<button type="button" class="bk-btn${primary ? ' bk-primary' : ''}" data-bk="${what}"${S.busy ? ' aria-disabled="true"' : ''}>${label}</button>`;
const heading = (text) => `<h2 id="manage-h" tabindex="-1">${esc(text)}</h2>`;
const home = '<div class="bk-acts"><a class="bk-btn" href="../">Go to Everyspace</a></div>';
const time = (iso) => `<div class="bk-when"><h3>${esc(when(iso, S.tz))}</h3></div>`;

const VIEWS = {
  loading: () => '<p role="status">Loading your call…</p>',
  soon: () => `${heading('Nothing to manage yet')}<p>Online booking is not open yet. To ask for a call, or to change one, write to us at <a href="mailto:${esc(contactEmail())}">${esc(contactEmail())}</a>.</p>${home}`,
  nolink: () => `${heading('Open the link in your email again')}<p>For your safety this page forgets the link when it is reloaded. If the link still does not work, it may be old or incomplete.</p>${home}`,
  closed: () => `${heading('We cannot reach the booking service right now')}${mail(S.slots?.contact_email)}`,
  error: () => `${heading("We couldn't reach the booking service")}<p>Check your connection.</p><div class="bk-acts">${button('retry', 'Try again', true)}</div>`,
  call() {
    const { status, start_utc: start, first_name: name, can_cancel: canCancel, can_rebook: canRebook } = S.call;
    const [title, text] = STATUS[status] ?? ['Your call', ''];
    const acts = `${canRebook ? button('times', 'Pick another time', !canCancel) : ''}${canCancel ? button('ask', 'Cancel this call') : ''}`;
    return `${heading(title)}${name ? `<p>Hi ${esc(name)},${text ? ` ${esc(text.charAt(0).toLowerCase() + text.slice(1))}` : ' here is your call.'}</p>` : `<p>${esc(text)}</p>`}${time(start)}${acts ? `<div class="bk-acts">${acts}</div>` : home}`;
  },
  ask: () => `${heading('Cancel this call?')}${time(S.call.start_utc)}<p>This frees the time for someone else.</p><div class="bk-acts">${button('back', 'Keep my call', true)}${button('cancel', S.busy ? 'Cancelling…' : 'Yes, cancel it')}</div>`,
  times: () => `${heading('Pick another time')}<p>Your call now: ${esc(when(S.call.start_utc, S.tz))}</p><div class="bk-acts">${button('back', 'Keep it as it is')}</div>${zonePicker(S.tz)}<div class="bk-slots" aria-busy="${S.loading}">${timesList({ slots: S.slots, loading: S.loading })}</div>`,
  confirm: () => `${heading('Ask for this new time?')}${time(S.picked)}<p>It takes the place of ${esc(when(S.call.start_utc, S.tz))}. We confirm by email.</p><div class="bk-acts">${button('rebook', S.busy ? 'Sending…' : 'Yes, ask for this time', true)}${button('times', 'Choose a different time')}</div>`,
};

function render(focus = true) {
  box.innerHTML = `${S.notice ? `<p class="bk-notice">${esc(S.notice)}</p>` : ''}${VIEWS[S.view]()}`;
  box.dataset.view = S.view;
  if (focus) document.getElementById('manage-h')?.focus();
  live.textContent = S.notice;
}
function show(view, notice = '') { S.view = view; S.notice = notice; S.busy = false; render(); }

// Runs one call to the server; whatever goes wrong ends on a screen that says what to do next.
async function run(work) {
  if (S.busy) return;
  S.busy = true; S.notice = '';
  if (S.view !== 'loading') render(false);
  try { await work(); } catch (error) {
    S.busy = false;
    if (error.code === 'NETWORK') { S.retry = () => run(work); show('error'); }
    else if (error.code === 'NOT_OPEN') show('soon');
    else if (error.code === 'PAUSED' || error.code === 'UNAVAILABLE') { S.slots = { contact_email: error.detail?.contact_email }; show('closed'); }
    else if (error.code === 'VALIDATION' && error.detail?.field === 'manage_token') show('nolink');
    else if (error.code === 'SLOT_TAKEN') pickTimes('That time was just taken. Please pick another one.');
    else show(S.call ? 'call' : 'error', error.code === 'RATE_LIMITED' ? 'Too many attempts from here. Please wait a few minutes, then try again.' : 'That did not work. Please open the link in your email again.');
    if (S.view === 'error' && !S.retry) S.retry = load;
  }
}

function load() {
  return run(async () => {
    const call = await api('manage_get', { manage_token: S.token });
    const active = ['requested', 'accepted'].includes(call.status);
    S.call = { ...call, can_cancel: call.can_cancel ?? active, can_rebook: call.can_rebook ?? (active || call.status === 'expired' || (call.status === 'declined' && rebook)) };
    S.busy = false;
    if (S.call.can_rebook && S.rebookFirst) { S.rebookFirst = false; pickTimes(); } else show('call');
  });
}

async function pickTimes(notice = '') {
  const seq = ++S.seq;
  S.loading = true; S.slots = null;
  show('times', notice);
  let slots = null, failed = null;
  try { slots = await api('slots', { tz: S.tz }); } catch (error) { failed = error; }
  if (seq !== S.seq || S.view !== 'times') return; // a newer list, or the visitor went elsewhere
  S.loading = false;
  if (!failed) S.slots = slots;
  else if (failed.code === 'NETWORK') { S.retry = () => pickTimes(notice); show('error'); return; }
  else S.slots = { [failed.code === 'PAUSED' ? 'paused' : 'unavailable']: true, contact_email: failed.detail?.contact_email };
  const held = document.activeElement?.id;
  render(false);
  if (held) document.getElementById(held)?.focus();
}

box.addEventListener('click', (event) => {
  const target = event.target.closest('[data-bk]');
  if (!target || S.busy) return;
  const what = target.dataset.bk;
  if (what === 'retry') { const again = S.retry; S.retry = null; again?.(); }
  else if (what === 'times') pickTimes();
  else if (what === 'back') show('call');
  else if (what === 'ask') show('ask');
  else if (what === 'pick') { S.picked = target.dataset.start; show('confirm'); }
  else if (what === 'cancel') run(async () => {
    const { status } = await api('manage_cancel', { manage_token: S.token });
    S.call = { ...S.call, status, can_cancel: false, can_rebook: false };
    show('call');
  });
  else if (what === 'rebook') run(async () => {
    const moved = await api('manage_rebook', { manage_token: S.token, start_utc: S.picked, tz: S.tz });
    // the old link is used up; the answer carries the new one
    const next = new URLSearchParams(String(moved.manage_url ?? '').split('#')[1] ?? '').get('manage');
    S.token = next || S.token;
    S.call = { ...S.call, status: moved.status, start_utc: moved.start_utc ?? S.picked, can_cancel: !!next, can_rebook: !!next };
    show('call');
  });
});
box.addEventListener('change', (event) => { if (event.target.id === 'bk-tz') { S.tz = event.target.value; pickTimes(); } });
// another link from an email opened in this same tab changes only the part after the #: start again with it
addEventListener('hashchange', () => { if (/[#&]manage=/.test(location.hash)) location.reload(); });

S.rebookFirst = rebook;
if (!isOpen()) show('soon');
else if (!S.token) show('nolink');
else load();
