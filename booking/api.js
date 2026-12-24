// The public booking API (workstream contract v1): POST JSON with an `action` field.
// Placeholder until the backend is deployed: replace YOUR-PROJECT-REF with the Supabase project reference.
const FUNCTION_URL = 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/booking';

// Tests and the local harness point the window at a mock. Honoured only on this computer.
function endpoint() {
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
    const override = globalThis.EVERYSPACE_BOOKING_URL ?? document.querySelector('meta[name="everyspace-booking-url"]')?.content;
    if (override) return override;
  }
  return FUNCTION_URL;
}

export class ApiError extends Error {
  constructor(code, detail = {}) { super(code); this.code = code; this.detail = detail; }
}

export async function api(action, body = {}) {
  let data;
  try {
    const response = await fetch(endpoint(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ action, ...body }),
      signal: AbortSignal.timeout?.(15000),
    });
    data = await response.json();
    if (!response.ok && !data?.error) throw new ApiError('NETWORK');
  } catch (error) {
    throw error instanceof ApiError ? error : new ApiError('NETWORK');
  }
  if (data?.error) throw new ApiError(data.error.code ?? 'UNAVAILABLE', { ...data, ...data.error });
  return data ?? {};
}

export const track = (event) => { api('track', { event }).catch(() => {}); };
