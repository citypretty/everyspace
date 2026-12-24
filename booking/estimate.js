// The estimate the visitor is looking at, if there is one. Read only; it leaves the browser only when the visitor ticks
// "Share my estimate for the call".
export function currentEstimate(doc = document, store = () => globalThis.sessionStorage) {
  const headline = doc.querySelector('#view-earn:not([hidden]) #earn-headline[data-low-cents]');
  if (headline) {
    const address = doc.getElementById('address')?.value?.trim();
    const summary = headline.textContent.replace(/\s+/g, ' ').trim().slice(0, 300);
    return { ...(address ? { address: address.slice(0, 300) } : {}), summary };
  }
  // the Host Console's sign-in view keeps the address handed over from the estimator for this tab
  try {
    const address = JSON.parse(store().getItem('everyspace.pendingPlace') ?? 'null')?.address;
    if (typeof address === 'string' && address.trim()) return { address: address.trim().slice(0, 300) };
  } catch { /* nothing kept */ }
  return null;
}
