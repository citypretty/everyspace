// The demo player near the top of the home page: the product step by step, on sample data, playing by itself, silently.
// It holds still while the visitor points at it or focuses inside it, when it is off screen, when the tab is hidden and
// while the booking window is open. With reduced motion it never moves: the visitor steps through with the buttons.
import { STEPS } from './steps.js';

const TICK_MS = 50;
const TYPE_FROM = 400, TYPE_TO = 2800, GLIDE_MS = 1050;
let mounting = null;

function styles() {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./tour.css', import.meta.url).href;
  const ready = new Promise((resolve, reject) => { link.onload = resolve; link.onerror = () => { link.remove(); reject(new Error('demo styles did not load')); }; });
  document.head.append(link);
  return ready;
}

export function mount(host, options = {}) {
  mounting ??= styles().then(() => build(host, options)).catch((e) => { mounting = null; throw e; });
  return mounting;
}

function build(host, { booking = () => false }) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const total = STEPS.length;
  const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
  const PLAY = 'M7 4.5v15l12-7.5z', PAUSE = 'M8 5v14M16 5v14';
  const GROW = 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', SHRINK = 'M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5';
  // Pause comes first in the markup, so it is the first thing a keyboard reaches; the stylesheet puts it in its place.
  host.innerHTML = `<div class="xd" data-playing="false">
    <div class="xd-say" aria-live="off" aria-atomic="true">
      <p class="xd-title"></p>
      <p class="xd-line"><span class="xd-caption"></span> <span class="xd-count"></span></p>
    </div>
    <div class="xd-frame">
      <div class="xd-bar" aria-hidden="true"><span class="xd-dots"><i></i><i></i><i></i></span><span class="xd-url"></span><span class="xd-tag">Sample data</span></div>
      <div class="xd-screen" role="img">
        <div class="xd-view" inert></div>
        <svg class="xd-pointer" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 2.5 4 19l4.6-4 3 6.6 3.4-1.5-3-6.4 6.1-.3z"/></svg>
      </div>
    </div>
    <div class="xd-controls" role="group" aria-label="Demo controls">
      <button type="button" class="xd-ctl xd-play" data-do="toggle"></button>
      <button type="button" class="xd-ctl xd-back" data-do="back" aria-label="Back one step">${icon('m15 5-7 7 7 7')}</button>
      <div class="xd-strip">
        ${STEPS.map((s, i) => `<button type="button" class="xd-step" data-step="${i}"><span class="xd-track" aria-hidden="true"><span class="xd-fill"></span></span><span class="xd-name">${s.label}</span><span class="xd-sr xd-state"></span></button>`).join('')}
      </div>
      <button type="button" class="xd-ctl xd-next" data-do="next" aria-label="Next step">${icon('m9 5 7 7-7 7')}</button>
      <button type="button" class="xd-ctl xd-full" data-do="full"></button>
    </div>
    <p class="xd-note">Made-up sample data. Not a promise of earnings.</p>
  </div>`;

  const $ = (q) => host.querySelector(q);
  const root = $('.xd'), say = $('.xd-say'), screen = $('.xd-screen'), view = $('.xd-view'), pointer = $('.xd-pointer'), strip = $('.xd-strip');
  const playButton = $('.xd-play'), fullButton = $('.xd-full');
  const buttons = [...host.querySelectorAll('.xd-step')];
  const fills = buttons.map((b) => b.querySelector('.xd-fill'));
  const holds = new Set(['offscreen']); // reasons to wait that end by themselves
  let at = 0, elapsed = 0, timer = 0, last = 0, aimed = false, arrived = false;
  let paused = reduced.matches; // the visitor's own choice: Pause, or stepping by hand
  let still = false;            // the step is shown finished, not being played

  // the tip of the pointer lands near the lower right of the control, so it never hides the words
  function aim() {
    aimed = true;
    const target = view.querySelector('[data-target]');
    const box = screen.getBoundingClientRect(), t = target.getBoundingClientRect();
    const x = t.left - box.left + Math.min(t.width * .72, t.width - 10), y = t.top - box.top + t.height * .62;
    pointer.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function arrive() {
    arrived = true;
    view.querySelector('[data-target]').classList.add('is-hit');
    view.querySelectorAll('[data-after]').forEach((el) => el.classList.add('is-on'));
    aim(); // what appeared may have moved the control
  }

  function fill() {
    const now = still ? 1 : Math.min(1, elapsed / STEPS[at].ms);
    fills.forEach((f, i) => { f.style.transform = `scaleX(${i < at ? 1 : i > at ? 0 : now})`; });
  }

  // what the screen looks like `elapsed` ms into the step
  function frame() {
    const typed = view.querySelector('[data-type]');
    if (typed) {
      const text = typed.dataset.type;
      const n = still ? text.length : Math.floor(Math.min(1, Math.max(0, (elapsed - TYPE_FROM) / (TYPE_TO - TYPE_FROM))) * text.length);
      typed.textContent = text.slice(0, n);
    }
    const aimAt = typed ? TYPE_TO + 200 : 1200;
    if (still || elapsed >= aimAt) {
      if (!aimed) aim();
      if (!arrived && (still || elapsed >= aimAt + GLIDE_MS)) arrive();
    }
    fill();
  }

  function show(i, { finished = false } = {}) {
    const step = STEPS[i];
    at = i;
    elapsed = 0;
    still = finished || reduced.matches;
    aimed = arrived = false;
    view.innerHTML = step.html();
    view.dataset.id = step.id;
    root.dataset.step = step.id;
    root.classList.toggle('xd-still', still);
    screen.setAttribute('aria-label', `Sample screen. ${step.alt}`);
    $('.xd-url').textContent = step.url;
    $('.xd-title').textContent = step.title;
    $('.xd-caption').textContent = step.caption;
    $('.xd-count').textContent = `Step ${i + 1} of ${total}`;
    buttons.forEach((b, n) => {
      b.toggleAttribute('data-done', n < i);
      if (n === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      b.querySelector('.xd-state').textContent = n < i ? ', done' : '';
    });
    // bring the step into its own row without ever scrolling the page
    const b = buttons[i];
    strip.scrollTo({ left: b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2, behavior: reduced.matches ? 'auto' : 'smooth' });
    frame();
  }

  function tick() {
    const now = performance.now();
    elapsed += Math.min(now - last, 4 * TICK_MS); // a throttled timer must not jump over a step
    last = now;
    if (elapsed >= STEPS[at].ms) show((at + 1) % total);
    else frame();
  }

  function apply() {
    const running = !paused && !reduced.matches && holds.size === 0;
    root.dataset.playing = String(running);
    say.setAttribute('aria-live', paused || reduced.matches ? 'polite' : 'off');
    playButton.hidden = reduced.matches; // nothing moves, so there is nothing to pause
    const label = paused ? 'Play' : 'Pause';
    // only on a change: replacing the icon between mouse down and mouse up would swallow the click
    if (playButton.dataset.label !== label) {
      playButton.dataset.label = label;
      playButton.innerHTML = `${icon(paused ? PLAY : PAUSE)}<span>${label}</span>`;
    }
    if (running && !timer) { last = performance.now(); timer = setInterval(tick, TICK_MS); }
    if (!running && timer) { clearInterval(timer); timer = 0; }
  }

  const hold = (reason, on) => { if (on) holds.add(reason); else holds.delete(reason); apply(); };

  function choose(i) {
    paused = true;
    apply(); // the caption region is polite before its words change
    show((i + total) % total, { finished: true });
  }

  function toggle() {
    paused = !paused;
    if (!paused) {
      holds.delete('hover'); // Play means play, even with the pointer or the focus still on the button
      holds.delete('focus');
      if (still) show(at);
    }
    apply();
  }

  // full screen, with a large in-page view where the browser has no full screen for elements (iPhone)
  const isFull = () => document.fullscreenElement === root || root.classList.contains('xd-large');
  function labelFull() {
    const label = isFull() ? 'Leave full screen' : 'Full screen';
    fullButton.setAttribute('aria-label', label);
    fullButton.title = label;
    fullButton.innerHTML = icon(isFull() ? SHRINK : GROW);
  }
  function large(on) {
    root.classList.toggle('xd-large', on);
    document.documentElement.classList.toggle('xd-noscroll', on);
    labelFull();
  }
  function leave() {
    if (document.fullscreenElement === root) document.exitFullscreen().catch(() => {});
    if (root.classList.contains('xd-large')) large(false);
  }
  function enter() {
    if (document.fullscreenEnabled && root.requestFullscreen) root.requestFullscreen().catch(() => large(true));
    else large(true);
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.step) choose(Number(b.dataset.step));
    else if (b.dataset.do === 'back') choose(at - 1);
    else if (b.dataset.do === 'next') choose(at + 1);
    else if (b.dataset.do === 'full') { if (isFull()) leave(); else enter(); }
    else toggle();
  });
  root.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const onStep = e.target.matches('.xd-step');
    choose(at + (e.key === 'ArrowRight' ? 1 : -1));
    if (onStep) buttons[at].focus({ preventScroll: true });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && root.classList.contains('xd-large')) { large(false); fullButton.focus({ preventScroll: true }); }
  });
  document.addEventListener('fullscreenchange', labelFull);
  root.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') hold('hover', true); });
  root.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') hold('hover', false); });
  root.addEventListener('focusin', (e) => { if (!root.contains(e.relatedTarget)) hold('focus', true); });
  root.addEventListener('focusout', (e) => {
    if (root.contains(e.relatedTarget)) return;
    if (e.relatedTarget && root.classList.contains('xd-large')) large(false); // never leave the focus behind the large view
    hold('focus', false);
  });
  document.addEventListener('visibilitychange', () => hold('hidden', document.hidden));
  document.addEventListener('everyspace:booking-open', () => { leave(); hold('booking', true); });
  document.addEventListener('everyspace:booking-close', () => hold('booking', false));
  new IntersectionObserver((entries) => hold('offscreen', entries[entries.length - 1].intersectionRatio < .35), { threshold: [0, .35] }).observe(root);
  new ResizeObserver(() => { if (aimed) aim(); }).observe(screen);
  reduced.addEventListener('change', () => { paused = reduced.matches || paused; apply(); show(at, { finished: paused }); });

  if (document.hidden) holds.add('hidden');
  if (booking()) holds.add('booking');
  labelFull();
  show(0);
  apply();
}
