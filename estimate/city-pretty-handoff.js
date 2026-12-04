import { MAX_HANDOFF_BYTES, readCityPrettyHandoff } from '../core/city-pretty-handoff.js';
import { lookupLaHandoffAddress } from '../core/providers/la-assessor.js';

export function initCityPrettyHandoff(root, useAddress) {
  const fileInput = root.querySelector('#handoff-file');
  const preview = root.querySelector('#handoff-preview');
  const status = root.querySelector('#handoff-status');
  const check = root.querySelector('#handoff-check');
  const use = root.querySelector('#handoff-use');
  let selection = 0;
  let handoff = null;
  let address = null;

  fileInput.addEventListener('change', async () => {
    const current = ++selection;
    handoff = null;
    address = null;
    preview.hidden = check.hidden = use.hidden = true;
    check.disabled = false;
    status.textContent = '';
    const [file] = fileInput.files;
    if (!file) return;
    try {
      if (file.size > MAX_HANDOFF_BYTES) throw new Error('Choose a City Pretty handoff smaller than 8 KB.');
      const parsed = await readCityPrettyHandoff(await file.text());
      if (current !== selection) return;
      handoff = parsed;
      preview.textContent = `LA County parcel ${handoff.ain} · City Pretty release ${handoff.releaseId}`;
      preview.hidden = check.hidden = false;
    } catch (error) {
      if (current === selection) status.textContent = error.message;
    }
  });

  check.addEventListener('click', async () => {
    if (!handoff) return;
    const current = selection;
    check.disabled = true;
    status.textContent = 'Checking the current parcel record…';
    const result = await lookupLaHandoffAddress(handoff.ain, handoff.point, {
      fetch: (url, options) => fetch(url, options), timeoutMs: 5000,
    });
    if (current !== selection) return;
    check.disabled = false;
    if (!result.ok) {
      status.textContent = result.reason;
      return;
    }
    address = result.address;
    status.textContent = `LA County confirmed the parcel at ${address}.`;
    use.hidden = false;
    check.hidden = true;
  });

  use.addEventListener('click', () => {
    if (address) useAddress(address);
  });
}
