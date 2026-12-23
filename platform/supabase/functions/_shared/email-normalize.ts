// One email address per real person: the same cleaning as signup_guard.normalize_email in
// migrations/20261223010000_signup_guard.sql. Both are tested with the same examples (tests/signup-guard.test.ts), so
// change them together.
//   any address      trimmed, lower case, "+tag" removed from the part before the @
//   gmail, googlemail  dots before the @ removed too, and googlemail.com becomes gmail.com
const GOOGLE = new Set(['gmail.com', 'googlemail.com']);

/** The cleaned address, or null when the text is not an email address. For comparing only: always send mail to the original. */
export function normalizeEmail(email: string | null | undefined): string | null {
  const clean = (email ?? '').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').toLowerCase();
  const at = clean.lastIndexOf('@');
  if (at < 1 || at === clean.length - 1) return null;
  const domain = clean.slice(at + 1);
  const whole = clean.slice(0, at);
  const local = whole.split('+')[0];
  if (GOOGLE.has(domain)) return `${local.replaceAll('.', '') || whole}@gmail.com`;
  return `${local || whole}@${domain}`; // "+sample@example.com" has nothing before the tag: keep it as written
}
