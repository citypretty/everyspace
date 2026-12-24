// Encrypts the one thing that opens the owner's Google account: AES-256-GCM, a new random nonce each time, WebCrypto only.
//
// The secret holds one or more keys, separated by commas, each 32 random bytes in base64. The first one encrypts; all of them can
// decrypt. A key's id is the start of its own SHA-256, so nobody has to name keys, and the id says nothing about a random key.
import { sha256 } from '../crypto.ts';

type Bytes = Uint8Array<ArrayBuffer>;
const enc = new TextEncoder();
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s: string): Bytes => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));

export const base64 = (b: Uint8Array) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
export const base64url = (b: Uint8Array) => base64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromBase64url = (s: string): Bytes => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** The keys in the secret, or null when one of them is not 32 bytes of base64. */
export function readKeys(secret: string): Bytes[] | null {
  try {
    const keys = secret.split(',').map((k) => fromBase64url(k.trim()));
    return keys.length && keys.every((k) => k.length === 32) ? keys : null;
  } catch { return null; }
}
const keyId = async (key: Bytes) => (await sha256(`key:${toHex(key)}`)).slice(0, 12);
const load = (key: Bytes, use: 'encrypt' | 'decrypt') => crypto.subtle.importKey('raw', key, 'AES-GCM', false, [use]);

export type Sealed = { token_hex: string; token_key_id: string };

/** @param label what the text is for; opening it under another label fails, so a stored value cannot be swapped for another one. */
export async function seal(keys: Bytes[], text: string, label: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(label) }, await load(keys[0], 'encrypt'), enc.encode(text));
  return { token_hex: toHex(iv) + toHex(new Uint8Array(box)), token_key_id: await keyId(keys[0]) };
}
/** null when no key fits or the stored value was changed. */
export async function open(keys: Bytes[], sealed: Sealed, label: string): Promise<string | null> {
  for (const key of keys) {
    if (await keyId(key) !== sealed.token_key_id) continue;
    const all = fromHex(sealed.token_hex);
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: enc.encode(label) }, await load(key, 'decrypt'), all.slice(12));
      return new TextDecoder().decode(plain);
    } catch { return null; }
  }
  return null;
}
