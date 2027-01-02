// "Book a 15-minute call": a modal window with the open times, a short form, an emailed 6-digit code and a receipt.
// Everything typed lives in memory only. The server decides what is free; this file only shows its answers.
// Fallback mode (no server address yet, see api.js): an optional day and a button that opens an email. No call, nothing stored.
import { api, contactEmail, isOpen, track } from './api.js';
import { currentEstimate } from './estimate.js';
import { detectZone, esc, svg, timesList, when, zonePicker } from './times.js';

const ICONS = {
  close: 'M6 6l12 12M18 6 6 18',
  ask: 'M4 5h16v11H9l-5 4zM10 9a2 2 0 1 1 2.5 2v1M12.5 14h0',
  see: 'M2 12s3.5-6 10-6 10 6 10 6-3.500 6-10 6S2 12 2 12zM12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z',
  step: 'M4 19h5v-5h5V9h6M16 5l4 4-4 4',
  done: 'M4 12.500 9.500 18 20 6.500',
  lot: 'M4 4h16v16H4zM4 11h7v9m0-9 4-3 5 4',
};
const ROLES = [['homeowner', 'Homeowner'], ['property_manager', 'Property manager'], ['host', 'Host already renting'], ['other', 'Other']];
const NOTE_MAX = 500;

// A random number that tells the server "same browser as before", so a new hold frees this browser's previous one and nobody else's.
// Kept in sessionStorage only (this tab); it says nothing about the visitor.
const BROWSER_KEY = 'everyspace.booking-browser';
let browserId = null;
function browserToken() {
  try { browserId ??= sessionStorage.getItem(BROWSER_KEY); } catch { /* storage off: it lasts as long as the page */ }
  if (!/^[0-9a-f]{32}$/.test(browserId ?? '')) {
    browserId = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    try { sessionStorage.setItem(BROWSER_KEY, browserId); } catch { /* same */ }
  }
  return browserId;
}

const emptyForm = () => ({ first_name: '', last_name: '', email: '', role: '', note: '', share: false, website: '' });

let S = null; // the state of the open window
let dialog = null;
let opener = null;
let tick = null;
let styles = null;

export function ready() {
  return (styles ??= new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./booking.css', import.meta.url).href;
    link.onload = () => resolve();
    link.onerror = () => { link.remove(); styles = null; reject(new Error('booking.css did not load')); };
    document.head.append(link);
  }));
}

export function open(button) {
  if (dialog) return;
  opener = button;
  const tz = detectZone();
  const isReady = isOpen(); // false until the booking service has an address: then fallback mode, which calls nothing
  S = { tz, view: isReady ? 'times' : 'mail', day: null, slots: null, loading: isReady, busy: false, form: emptyForm(), errors: {}, hold: null, code: '', triesLeft: null, resendAt: 0, notice: '', failure: null, confirming: false, seq: 0, estimate: null };
  build();
  document.documentElement.classList.add('bk-locked');
  dialog.showModal();
  document.dispatchEvent(new CustomEvent('everyspace:booking-open'));
  if (isReady) track('button_click');
  render();
  focus('#bk-title');
  tick = setInterval(onTick, 500);
  if (isReady) loadSlots();
}

function close() {
  if (!dialog) return;
  clearInterval(tick);
  dialog.close();
  dialog.remove();
  dialog = null;
  S = null;
  document.documentElement.classList.remove('bk-locked');
  opener?.focus();
  document.dispatchEvent(new CustomEvent('everyspace:booking-close'));
}

const hasData = () => S.view !== 'sent' && ['first_name', 'last_name', 'email', 'role', 'note'].some((k) => S.form[k].trim());

function askClose() {
  if (!hasData()) { close(); return; }
  S.confirming = true;
  renderConfirm();
  focus('#bk-keep');
}

function keepEditing() {
  S.confirming = false;
  renderConfirm();
  focus('#bk-title');
}

function build() {
  dialog = document.createElement('dialog');
  dialog.className = 'bk-dialog';
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'bk-title');
  dialog.innerHTML = `
    <div class="bk-main">
      <header class="bk-head">
        <div>
          <div class="bk-logo"><i aria-hidden="true">${svg(ICONS.lot)}</i>Everyspace</div>
          <h2 id="bk-title" tabindex="-1">Book a call with EverySpace</h2>
          <p class="bk-lede">It's a 15-minute video call.${S.view === 'mail' ? '' : ' Pick any open time below.'}</p>
        </div>
        <button type="button" class="bk-close" data-bk="close" aria-label="Close">${svg(ICONS.close)}</button>
      </header>
      <ul class="bk-points" role="list">
        <li>${svg(ICONS.ask)}<span>Bring your questions.</span></li>
        <li>${svg(ICONS.see)}<span>See EverySpace live.</span></li>
        <li>${svg(ICONS.step)}<span>Leave knowing your next step.</span></li>
      </ul>
      <div class="bk-body"></div>
      <p class="bk-live" role="alert"></p>
    </div>
    <div class="bk-confirm" hidden></div>`;
  dialog.addEventListener('keydown', onKey);
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); if (S?.confirming) keepEditing(); else askClose(); });
  dialog.addEventListener('close', () => { if (dialog && !dialog.open) close(); });
  dialog.addEventListener('click', onClick);
  dialog.addEventListener('input', onInput);
  dialog.addEventListener('change', onChange);
  dialog.addEventListener('submit', onSubmit);
  document.body.append(dialog);
}

const $ = (selector) => dialog?.querySelector(selector);
const focus = (selector) => $(selector)?.focus();
function announce(text) {
  const live = $('.bk-live');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { if (live.isConnected) live.textContent = text; }, 30);
}

function onKey(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    if (S.confirming) keepEditing(); else askClose();
    return;
  }
  if (event.key !== 'Tab') return;
  const scope = S.confirming ? $('.bk-confirm') : $('.bk-main');
  const items = [...scope.querySelectorAll('a[href], button, input, select, textarea')].filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const at = document.activeElement;
  if (event.shiftKey && (at === first || at?.id === 'bk-title')) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && at === last) { event.preventDefault(); first.focus(); }
}

function renderConfirm() {
  const box = $('.bk-confirm');
  $('.bk-main').inert = S.confirming;
  box.hidden = !S.confirming;
  box.innerHTML = S.confirming ? `<div class="bk-sheet" role="alertdialog" aria-labelledby="bk-confirm-h">
      <h3 id="bk-confirm-h">Close and lose what you typed?</h3>
      <div class="bk-row"><button type="button" class="bk-btn bk-primary" id="bk-keep" data-bk="keep">Keep editing</button><button type="button" class="bk-btn" data-bk="discard">Close anyway</button></div>
    </div>` : '';
}

/* ---------------------------------------------------------------- views */

const notice = () => (S.notice ? `<p class="bk-notice" id="bk-notice" tabindex="-1">${esc(S.notice)}</p>` : '');
const failure = () => (S.failure ? `<div class="bk-notice bk-bad"><p>We couldn't reach the booking service. Check your connection. Nothing you typed is lost.</p><button type="button" class="bk-btn" data-bk="retry" id="bk-retry">Try again</button></div>` : '');
const ownHold = (start) => S.hold && S.hold.start_utc === start && S.hold.expires > Date.now();

const err = (name) => (S.errors[name] ? `<p class="bk-error" id="bk-${name}-error">${esc(S.errors[name])}</p>` : '');
const invalid = (name, extra = '') => `aria-describedby="${[S.errors[name] ? `bk-${name}-error` : '', extra].filter(Boolean).join(' ')}" aria-invalid="${S.errors[name] ? 'true' : 'false'}"`;
const field = (name, label, type, autocomplete, max) => `<div class="bk-field">
  <label for="bk-${name}">${label}</label>
  <input id="bk-${name}" name="${name}" type="${type}" autocomplete="${autocomplete}" maxlength="${max}" value="${esc(S.form[name])}" ${invalid(name)} required>
  ${err(name)}</div>`;

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const holdLeft = () => Math.max(0, Math.ceil((S.hold.expires - Date.now()) / 1000));

function whenBar() {
  const expired = !holdLeft();
  return `<div class="bk-when"><h3 id="bk-when" tabindex="-1">${esc(when(S.hold.start_utc, S.tz))}</h3><button type="button" class="bk-link" data-bk="change">Change time</button></div>
    <p class="bk-hold"${expired ? ' hidden' : ''}>We're holding this time for you for 10 minutes. <span class="bk-count" data-count>${clock(holdLeft())}</span> left.</p>
    <div class="bk-notice bk-bad" data-expired${expired ? '' : ' hidden'}><p>Your 10-minute hold ran out. Pick a time again; what you typed is kept.</p><button type="button" class="bk-btn" data-bk="change">Pick a time again</button></div>`;
}

function formView() {
  return `${whenBar()}
  <form class="bk-form" novalidate data-form="details">
    <div class="bk-two">${field('first_name', 'First name', 'text', 'given-name', 80)}${field('last_name', 'Last name', 'text', 'family-name', 80)}</div>
    ${field('email', 'Email', 'email', 'email', 254)}
    <div class="bk-field"><label for="bk-role">I'm a...</label>
      <select id="bk-role" name="role" ${invalid('role')} required><option value="">Choose one</option>${ROLES.map(([v, l]) => `<option value="${v}"${S.form.role === v ? ' selected' : ''}>${l}</option>`).join('')}</select>${err('role')}</div>
    <div class="bk-field"><label for="bk-note">Anything you'd like us to know? (optional)</label>
      <textarea id="bk-note" name="note" rows="3" maxlength="${NOTE_MAX}" ${invalid('note', 'bk-note-count')}>${esc(S.form.note)}</textarea>
      <p class="bk-hint" id="bk-note-count">${S.form.note.length} of ${NOTE_MAX} characters</p>${err('note')}</div>
    ${S.estimate ? `<label class="bk-check"><input type="checkbox" name="share"${S.form.share ? ' checked' : ''}> <span>Share my estimate for the call</span></label>` : ''}
    <div class="bk-hp" aria-hidden="true"><label>Leave this empty<input type="text" name="website" tabindex="-1" autocomplete="off" value="${esc(S.form.website)}"></label></div>
    <p class="bk-hint">We use these details to set up your call. Read our <a href="#privacy">Privacy Policy</a>.</p>
    ${failure()}${notice()}
    <button class="bk-btn bk-primary bk-wide" type="submit"${S.busy ? ' aria-disabled="true"' : ''}>${S.busy ? 'Sending…' : 'Continue'}</button>
  </form>`;
}

function codeView() {
  const wait = Math.max(0, Math.ceil((S.resendAt - Date.now()) / 1000));
  const locked = S.triesLeft === 0;
  return `${whenBar()}
  <form class="bk-form" novalidate data-form="code">
    <p>We sent a 6-digit code to <strong>${esc(S.form.email)}</strong>. Type it here to send your request.</p>
    <div class="bk-field"><label for="bk-code">6-digit code</label>
      <input id="bk-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" value="${esc(S.code)}" ${invalid('code', S.triesLeft === null ? '' : 'bk-tries')}${locked ? ' disabled' : ''}>
      ${err('code')}${S.triesLeft === null ? '' : `<p class="bk-hint" id="bk-tries">${S.triesLeft} ${S.triesLeft === 1 ? 'try' : 'tries'} left</p>`}</div>
    ${failure()}${notice()}
    <button class="bk-btn bk-primary bk-wide" type="submit"${locked || S.busy ? ' aria-disabled="true"' : ''}>${S.busy ? 'Checking…' : 'Send my request'}</button>
    <div class="bk-row">
      <button type="button" class="bk-link" data-bk="resend"${wait ? ' aria-disabled="true"' : ''}>Send a new code<span data-resend>${wait ? ` in ${wait} s` : ''}</span></button>
      <button type="button" class="bk-link" data-bk="edit">Edit my details</button>
    </div>
  </form>`;
}

// The ten weekdays after today, in the visitor's own calendar. Nothing says they are free: the choice only goes into the email.
function weekdays(now = new Date()) {
  const noon = (offset) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12);
  const monday = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  const format = (d, style) => new Intl.DateTimeFormat('en-US', { weekday: style, month: style, day: 'numeric' }).format(d);
  const days = [];
  for (let i = 1; days.length < 10; i++) {
    const d = noon(i);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    days.push({ week: Math.round((monday(d) - monday(noon(0))) / (7 * 86400000)), long: format(d, 'long'), short: format(d, 'short') });
  }
  return days;
}

function mailHref(day) {
  const body = day ? `&body=${encodeURIComponent(`Hello,\r\n\r\nI would like a call on ${day}.\r\n`)}` : '';
  return `mailto:${contactEmail()}?subject=${encodeURIComponent('EverySpace call request')}${body}`;
}

function mailView() {
  const days = weekdays();
  const weeks = ['This week', 'Next week', 'Later'].map((title, week) => {
    const mine = days.filter((d) => d.week === week);
    if (!mine.length) return '';
    return `<div class="bk-week" role="group" aria-label="${title}"><h4>${title}</h4><div class="bk-times">${mine.map((d) => `<button type="button" class="bk-time" data-bk="day" data-day="${d.long}" aria-label="${d.long}" aria-pressed="${S.day === d.long}">${d.short}</button>`).join('')}</div></div>`;
  }).join('');
  return `<div class="bk-mail"><h3>Tell us when suits you</h3><p class="bk-hint">Pick a day if you like. The button opens an email to ${esc(contactEmail())}.</p>${weeks}<a class="bk-btn bk-primary bk-wide" data-mail href="${esc(mailHref(S.day))}">Email us</a></div>`;
}

// Changes the two things a choice touches, in place, so focus stays on the day. Pressing the chosen day again clears it.
function chooseDay(day) {
  S.day = S.day === day ? null : day;
  for (const b of dialog.querySelectorAll('[data-day]')) b.setAttribute('aria-pressed', String(b.dataset.day === S.day));
  $('[data-mail]').href = mailHref(S.day);
}

function render() {
  if (!dialog) return;
  const body = $('.bk-body');
  dialog.dataset.view = S.view;
  if (S.view === 'times') body.innerHTML = `${notice()}${zonePicker(S.tz)}${failure()}<div class="bk-slots" aria-busy="${S.loading || S.busy}">${timesList({ slots: S.slots, loading: S.loading, own: ownHold })}</div>`;
  else if (S.view === 'mail') body.innerHTML = mailView();
  else if (S.view === 'form') body.innerHTML = formView();
  else if (S.view === 'code') body.innerHTML = codeView();
  else body.innerHTML = `<div class="bk-empty bk-sent">${svg(ICONS.done, 'bk-big')}<h3 id="bk-sent" tabindex="-1">Request sent. We confirm by email.</h3><p>${esc(when(S.hold.start_utc, S.tz))}</p><button type="button" class="bk-btn bk-primary" data-bk="close">Done</button></div>`;
}

/* ---------------------------------------------------------------- actions */

// Runs one server call. Network failures keep the screen and offer the same action again.
async function run(action, onError) {
  const session = S;
  session.busy = true; session.failure = null; session.notice = '';
  render();
  try {
    await action(session);
  } catch (error) {
    if (S !== session) return;
    session.busy = false;
    if (error.code === 'NETWORK') {
      session.failure = () => run(action, onError);
      render(); focus('#bk-retry'); announce("We couldn't reach the booking service.");
    } else if (!common(error)) onError?.(error);
  }
}

// Errors that mean the same thing from any call.
function common(error) {
  if (error.code === 'SLOT_TAKEN') backToTimes('That time was just taken. Please pick another one. What you typed is kept.');
  else if (error.code === 'HOLD_EXPIRED') backToTimes('Your 10-minute hold ran out. Pick a time again. What you typed is kept.');
  else if (error.code === 'PAUSED' || error.code === 'UNAVAILABLE') {
    S.view = 'times'; S.hold = null;
    S.slots = { [error.code.toLowerCase()]: true, contact_email: error.detail.contact_email ?? S.slots?.contact_email };
    render(); focus('#bk-title'); announce('Online booking is not available right now.');
  } else if (error.code === 'RATE_LIMITED' || error.code === 'TOO_MANY_REQUESTS') {
    say(error.code === 'RATE_LIMITED' ? 'Too many attempts from here. Please wait a few minutes, then try again.' : 'This email already has requests waiting for our answer. We will confirm them by email.');
  } else return false;
  return true;
}

function say(text) {
  S.notice = text;
  render(); focus('#bk-notice'); announce(text);
}

function backToTimes(message) {
  S.view = 'times'; S.hold = null; S.busy = false; S.failure = null; S.code = ''; S.triesLeft = null; S.errors = {};
  S.notice = message;
  loadSlots();
  focus('#bk-notice');
  announce(message);
}

async function loadSlots() {
  const session = S;
  const seq = ++session.seq;
  session.loading = true; session.failure = null;
  render();
  try {
    const slots = await api('slots', { tz: session.tz });
    if (S !== session || seq !== session.seq) return;
    session.slots = slots;
  } catch (error) {
    if (S !== session || seq !== session.seq) return;
    session.slots = null;
    if (error.code === 'PAUSED' || error.code === 'UNAVAILABLE') session.slots = { [error.code.toLowerCase()]: true, contact_email: error.detail.contact_email };
    else { session.failure = () => loadSlots(); announce("We couldn't load the open times."); }
  }
  session.loading = false;
  const held = document.activeElement?.id;
  render();
  if (held && !dialog.contains(document.activeElement)) focus(`#${held}`);
}

function showForm() {
  S.view = 'form'; S.busy = false; S.failure = null; S.notice = '';
  S.estimate = currentEstimate();
  if (!S.estimate) S.form.share = false;
  render();
  focus('#bk-when');
}

function pick(start) {
  if (S.busy) return;
  if (ownHold(start)) { showForm(); return; }
  track('time_picked');
  run(async (session) => {
    const held = await api('hold', { start_utc: start, tz: session.tz, browser_token: browserToken() });
    if (S !== session) return;
    session.hold = { id: held.hold_id, token: held.hold_token, expires: Date.parse(held.hold_expires_at), start_utc: start };
    session.code = ''; session.triesLeft = null; session.errors = {};
    showForm();
  }, () => say('That did not work. Please try again.'));
}

const holdKeys = () => ({ hold_id: S.hold.id, hold_token: S.hold.token });

function requestBody() {
  const f = S.form;
  const body = { ...holdKeys(), first_name: f.first_name.trim(), last_name: f.last_name.trim(), email: f.email.trim(), role: f.role, website: f.website };
  if (f.note.trim()) body.note = f.note.trim();
  if (f.share && S.estimate) body.share_estimate = S.estimate;
  return body;
}

function invalidFields() {
  const f = S.form;
  const errors = {};
  if (!f.first_name.trim()) errors.first_name = 'Enter your first name.';
  if (!f.last_name.trim()) errors.last_name = 'Enter your last name.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) errors.email = 'Enter an email address, like name@example.com.';
  if (!f.role) errors.role = 'Choose the one that fits you best.';
  if (f.note.length > NOTE_MAX) errors.note = `Keep it under ${NOTE_MAX} characters.`;
  return errors;
}

function showErrors(errors) {
  S.errors = errors; S.busy = false;
  render();
  const names = Object.keys(errors);
  focus(`#bk-${names[0]}`);
  announce(names.map((n) => errors[n]).join(' '));
}

function sendCode(isResend) {
  if (S.busy || !holdLeft()) return;
  run(async (session) => {
    const sent = await api('request_code', requestBody());
    if (S !== session) return;
    session.busy = false;
    session.view = 'code'; session.code = ''; session.triesLeft = null; session.errors = {};
    session.resendAt = Date.now() + 1000 * (sent.resend_after_s ?? 60);
    render(); focus('#bk-code');
    announce(isResend ? 'A new code is on its way.' : 'We sent you a 6-digit code.');
  }, (error) => {
    if (error.code === 'TOO_MANY_CODES') say('Too many codes were sent to this email. Please wait an hour, then try again.');
    else if (error.code === 'VALIDATION') {
      const name = ['first_name', 'last_name', 'email', 'role', 'note'].includes(error.detail.field) ? error.detail.field : null;
      if (!name) { say('Something in the form was not accepted. Please check it and try again.'); return; }
      S.view = 'form';
      showErrors({ [name]: 'Please check this field.' });
    } else say('That did not work. Please try again.');
  });
}

function verify() {
  if (S.busy || S.triesLeft === 0 || !holdLeft()) return;
  const code = S.code.replace(/\D/g, '');
  if (code.length !== 6) { showErrors({ code: 'Enter the 6 digits from the email.' }); return; }
  S.errors = {};
  run(async (session) => {
    await api('verify_code', { ...holdKeys(), code });
    if (S !== session) return;
    session.busy = false; session.view = 'sent';
    render(); focus('#bk-sent'); announce('Request sent. We confirm by email.');
  }, (error) => {
    if (error.code === 'CODE_WRONG') {
      S.triesLeft = error.detail.tries_left ?? null;
      S.code = '';
      showErrors({ code: S.triesLeft === 0 ? 'Too many tries. Send a new code to start again.' : 'That code is not right. Check the email and try again.' });
    } else if (error.code === 'CODE_EXPIRED') { S.code = ''; showErrors({ code: 'This code has expired. Send a new one.' }); }
    else if (error.code === 'TOO_MANY_CODES') { S.triesLeft = 0; showErrors({ code: 'Too many tries. Please wait an hour, then try again.' }); }
    else say('That did not work. Please try again.');
  });
}

function onClick(event) {
  const link = event.target.closest('a[href="#privacy"]');
  if (link) { event.preventDefault(); return; } // placeholder until the policy page exists
  const target = event.target.closest('[data-bk]');
  if (!target || target.getAttribute('aria-disabled') === 'true') return;
  const what = target.dataset.bk;
  if (what === 'close') askClose();
  else if (what === 'discard') close();
  else if (what === 'keep') keepEditing();
  else if (what === 'pick') pick(target.dataset.start);
  else if (what === 'day') chooseDay(target.dataset.day);
  else if (what === 'change') { S.view = 'times'; S.busy = false; S.failure = null; S.notice = ''; loadSlots(); focus('#bk-title'); }
  else if (what === 'edit') showForm();
  else if (what === 'resend') sendCode(true);
  else if (what === 'retry') S.failure?.();
}

function onInput(event) {
  const el = event.target;
  if (el.name === 'code') { S.code = el.value; return; }
  if (!(el.name in S.form)) return;
  S.form[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  if (el.name === 'note') $('#bk-note-count').textContent = `${el.value.length} of ${NOTE_MAX} characters`;
}

function onChange(event) {
  if (event.target.id !== 'bk-tz') { onInput(event); return; }
  S.tz = event.target.value; S.notice = '';
  loadSlots();
}

function onSubmit(event) {
  event.preventDefault();
  if (event.target.dataset.form === 'code') { verify(); return; }
  const errors = invalidFields();
  if (Object.keys(errors).length) { showErrors(errors); return; }
  S.errors = {};
  sendCode(false);
}

// Updates the two countdowns in place, so nothing being typed is redrawn.
function onTick() {
  if (!S?.hold || (S.view !== 'form' && S.view !== 'code')) return;
  const left = holdLeft();
  const count = $('[data-count]');
  if (count) count.textContent = clock(left);
  const expired = $('[data-expired]');
  if (expired && !left && expired.hidden) {
    expired.hidden = false;
    $('.bk-hold').hidden = true;
    $('[type="submit"]')?.setAttribute('aria-disabled', 'true');
    announce('Your 10-minute hold ran out. Pick a time again.');
  }
  const resend = $('[data-resend]');
  if (resend) {
    const wait = Math.max(0, Math.ceil((S.resendAt - Date.now()) / 1000));
    resend.textContent = wait ? ` in ${wait} s` : '';
    if (wait) resend.parentElement.setAttribute('aria-disabled', 'true'); else resend.parentElement.removeAttribute('aria-disabled');
  }
}
