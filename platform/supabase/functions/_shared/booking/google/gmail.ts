// Emails from the owner's own Gmail address. The limit of 100 a day is kept by the database before an email gets here.
import type { Mail, MailPort } from '../ports.ts';
import { email, oneLine } from '../validate.ts';
import { base64, base64url } from './crypto.ts';
import { accessToken, api, refused } from './oauth.ts';
import type { Google } from './oauth.ts';
import { randomHex } from '../crypto.ts';

const SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const enc = new TextEncoder();

/** RFC 2047: a subject with accents or emoji becomes short encoded words, never cut inside a character. */
export function encodeSubject(subject: string): string {
  const s = oneLine(subject);
  if (/^[\x20-\x7e]*$/.test(s) && !s.includes('=?') && s.length <= 60) return s;
  const words: string[] = []; let word = '';
  for (const c of s) {
    if (enc.encode(word + c).length > 45) { words.push(word); word = ''; } // 45 bytes = 60 letters, under the limit of 75 with the frame
    word += c;
  }
  words.push(word);
  return words.map((w) => `=?UTF-8?B?${base64(enc.encode(w))}?=`).join('\r\n ');
}
const part = (type: string, text: string) => [`Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '',
  ...(base64(enc.encode(text.replace(/\r?\n/g, '\r\n'))).match(/.{1,76}/g) ?? [''])].join('\r\n');

/** The whole message, headers and all. Throws on an address that is not exactly one plain address. */
export function mime(from: string, m: Mail, boundary = `es-${randomHex(16)}`): string {
  return [`From: EverySpace <${email(from)}>`, `To: ${email(m.to)}`, `Subject: ${encodeSubject(m.subject)}`, 'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, part('text/plain', m.text), `--${boundary}`, part('text/html', m.html), `--${boundary}--`, ''].join('\r\n');
}

async function sendWith(g: Google, mail: Mail, lastWords: boolean): Promise<void> {
  const { account } = await accessToken(g, { lastWords });
  const r = await api(g, 'POST', SEND, { raw: base64url(enc.encode(mime(account, mail))) }, { once: true, lastWords });
  if (r.status !== 200) throw refused(g, 'mail', r);
}
export const googleMail = (g: Google): MailPort => ({ fake: false, send: (mail) => sendWith(g, mail, false) });
/** For the one alert when the permission is gone. */
export const sendLastWords = (g: Google, mail: Mail) => sendWith(g, mail, true);
