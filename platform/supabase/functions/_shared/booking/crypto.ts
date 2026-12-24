// Codes, tokens and hashes (WebCrypto only: the same code runs in Deno and in the Node tests).
const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, '0')).join('');

export const randomHex = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
export const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
export async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

/** Compares without stopping at the first difference, so the time taken says nothing about how close a guess was. */
export function sameText(a: string, b: string): boolean {
  const x = enc.encode(a); const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < y.length; i++) diff |= (x[i] ?? 0) ^ y[i];
  return diff === 0;
}

/** Six digits, every value equally likely. */
export function newCode(): string {
  const n = new Uint32Array(1);
  do crypto.getRandomValues(n); while (n[0] >= 4_294_000_000);
  return String(n[0] % 1_000_000).padStart(6, '0');
}
/** Salted per code AND keyed with the server secret: a million possibilities would fall in a second with a plain hash. */
export const codeHash = (secret: string, salt: string, code: string) => hmac(secret, `code:${salt}:${code}`);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** The key in a "Change or cancel" link: a random id and its signature. */
export const manageToken = async (secret: string, manageId: string) => `${manageId}.${await hmac(secret, `manage:${manageId}`)}`;
export async function readManageToken(secret: string, token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || token.length !== 101) return null;
  const id = token.slice(0, 36);
  return isUuid(id) && sameText(token, await manageToken(secret, id)) ? id : null;
}
