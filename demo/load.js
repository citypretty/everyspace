// Fetches the demo player only after the page has loaded, the browser is idle and the player is on or near the screen.
// A separate file, not an inline script, so a strict Content-Security-Policy allows it.
const section = document.getElementById('how-it-works-demo');
let booking = false; // remembered here in case the booking window opens before the player arrives
document.addEventListener('everyspace:booking-open', () => { booking = true; });
document.addEventListener('everyspace:booking-close', () => { booking = false; });

const load = () => import('./demo.js')
  .then((m) => m.mount(section.querySelector('[data-demo-mount]'), { booking: () => booking }))
  .catch(() => {}); // the placeholder stays; the address box does not depend on any of this

const watch = () => new IntersectionObserver((entries, observer) => {
  if (entries.some((e) => e.isIntersecting)) { observer.disconnect(); load(); }
}, { rootMargin: '300px' }).observe(section);
const idle = () => (window.requestIdleCallback ? requestIdleCallback(watch, { timeout: 1500 }) : setTimeout(watch, 200));

if (document.readyState === 'complete') idle();
else addEventListener('load', idle, { once: true });
