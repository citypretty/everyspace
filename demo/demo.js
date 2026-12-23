// "See how it works": a seven-step walkthrough of the product on sample data. Loaded only when the section nears the screen
// or Play is pressed (see index.html). It never starts by itself; choosing a step by hand pauses it.
import { STEPS, SAMPLE } from './steps.js';

const GLIDE_MS = 900;
let api = null;
let mounting = null;

function styles() {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./demo.css', import.meta.url).href;
  const ready = new Promise((resolve, reject) => { link.onload = resolve; link.onerror = () => { link.remove(); reject(new Error('demo styles did not load')); }; });
  document.head.append(link);
  return ready;
}

export async function mount(host, { play = false } = {}) {
  mounting ??= styles().then(() => { api = build(host); }).catch((e) => { mounting = null; throw e; });
  await mounting;
  if (play) api.play();
}

function build(host) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const total = STEPS.length;
  const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
  const hadFocus = host.contains(document.activeElement);
  host.innerHTML = `<div class="xd" data-playing="false">
    <div class="xd-frame">
      <div class="xd-bar" aria-hidden="true"><span class="xd-dots"><i></i><i></i><i></i></span><span class="xd-url"></span><span class="xd-tag">Sample data</span></div>
      <div class="xd-screen" role="img">
        <div class="xd-view" inert></div>
        <svg class="xd-pointer" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 2.5 4 19l4.6-4 3 6.6 3.4-1.5-3-6.4 6.1-.3z"/></svg>
      </div>
    </div>
    <div class="xd-say" aria-live="polite" aria-atomic="true"><span class="xd-count"></span><span class="xd-caption"></span></div>
    <div class="xd-strip" role="group" aria-label="Walkthrough steps">
      ${STEPS.map((s, i) => `<button type="button" class="xd-step" data-step="${i}"><span class="xd-mark" aria-hidden="true"></span><span>${s.label}</span><span class="xd-sr xd-state"></span></button>`).join('')}
    </div>
    <div class="xd-controls">
      <button type="button" class="xd-ctl" data-do="back" aria-label="Back one step">${icon('m15 5-7 7 7 7')}</button>
      <button type="button" class="xd-ctl xd-play" data-do="toggle"></button>
      <button type="button" class="xd-ctl" data-do="next" aria-label="Next step">${icon('m9 5 7 7-7 7')}</button>
    </div>
    <p class="xd-note">Sample data: ${SAMPLE.owner} of ${SAMPLE.street} is made up, like the dates and amounts. Not a promise of earnings.</p>
  </div>`;

  const $ = (q) => host.querySelector(q);
  const root = $('.xd'), screen = $('.xd-screen'), view = $('.xd-view'), pointer = $('.xd-pointer'), strip = $('.xd-strip');
  const playButton = $('.xd-play');
  const buttons = [...host.querySelectorAll('.xd-step')];
  let at = 0, seen = 0, playing = false, timer = 0, glide = 0;

  function setPlaying(on) {
    playing = on;
    root.dataset.playing = String(on);
    playButton.innerHTML = on ? `${icon('M8 5v14M16 5v14')}<span>Pause</span>` : `${icon('M7 4.5v15l12-7.5z')}<span>Play</span>`;
    clearTimeout(timer);
    if (on) timer = setTimeout(() => {
      if (at === total - 1) { seen = total; setPlaying(false); mark(); } else show(at + 1);
      if (playing) setPlaying(true);
    }, STEPS[at].ms);
  }

  function mark() {
    buttons.forEach((b, i) => {
      const done = i < seen && i !== at;
      b.toggleAttribute('data-done', done);
      if (i === at) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      b.querySelector('.xd-state').textContent = done ? ', done' : '';
    });
  }

  // the tip of the pointer lands near the lower right of the control, so it never hides the words
  function aim() {
    const target = view.querySelector('[data-target]');
    const box = screen.getBoundingClientRect(), t = target.getBoundingClientRect();
    const x = t.left - box.left + Math.min(t.width * .72, t.width - 10), y = t.top - box.top + t.height * .62;
    pointer.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function arrive() {
    screen.classList.add('is-there');
    view.querySelector('[data-target]').classList.add('is-hit');
    view.querySelectorAll('[data-after]').forEach((el) => el.classList.add('is-on'));
    aim(); // what appeared may have moved the control
  }

  function show(i) {
    const step = STEPS[i];
    at = i;
    seen = Math.max(seen, i);
    clearTimeout(glide);
    screen.classList.remove('is-there');
    view.innerHTML = step.html();
    view.dataset.id = step.id;
    screen.setAttribute('aria-label', `Sample screen. ${step.alt}`);
    $('.xd-url').textContent = step.url;
    $('.xd-count').textContent = `Step ${i + 1} of ${total}`;
    $('.xd-caption').textContent = step.caption;
    root.dataset.step = step.id;
    root.style.setProperty('--xd-ms', `${step.ms}ms`);
    mark();
    // scroll the chosen step into the row without ever scrolling the page
    const b = buttons[i];
    strip.scrollTo({ left: b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2, behavior: reduced.matches ? 'auto' : 'smooth' });
    if (reduced.matches) arrive();
    else { aim(); glide = setTimeout(arrive, GLIDE_MS + 150); }
  }

  const choose = (i) => { setPlaying(false); show(Math.min(total - 1, Math.max(0, i))); };
  const play = () => {
    if (playing) return;
    if (at === total - 1 && seen === total) { seen = 0; show(0); } // played to the end: start over
    else show(at);
    setPlaying(true);
  };

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.step) choose(Number(b.dataset.step));
    else if (b.dataset.do === 'back') choose(at - 1);
    else if (b.dataset.do === 'next') choose(at + 1);
    else if (playing) setPlaying(false);
    else play();
  });
  root.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const onStep = e.target.matches('.xd-step');
    choose(at + (e.key === 'ArrowRight' ? 1 : -1));
    if (onStep) buttons[at].focus({ preventScroll: true });
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden && playing) setPlaying(false); });
  new ResizeObserver(aim).observe(screen);

  setPlaying(false);
  show(0);
  if (hadFocus) playButton.focus({ preventScroll: true });
  return { play };
}
