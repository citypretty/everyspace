// The only booking code a page loads up front. The window (booking.js, booking.css) is fetched the first time a visitor
// points at, focuses or presses a "Book a call" button.
let loading = null;
const load = () => (loading ??= import('./booking.js').then((m) => m.ready().then(() => m)).catch((error) => { loading = null; throw error; }));

for (const button of document.querySelectorAll('[data-booking-open]')) {
  const warm = () => { load().catch(() => {}); };
  button.addEventListener('pointerenter', warm, { once: true });
  button.addEventListener('focus', warm, { once: true });
  button.addEventListener('click', () => { load().then((m) => m.open(button)).catch(() => {}); });
}
