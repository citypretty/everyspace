// Delete my account: POST /functions/v1/delete-account  { "confirm": "DELETE" }
//
// Signed-in hosts only, and only their own account: the user comes from the login token, never from the body.
// Deleting the login removes the profile, and with it (by the database's own "on delete cascade") every property, space,
// listing, calendar link, reservation, request, alert and AI manager record that belongs to it. Nothing is sent anywhere.
// Calendars on other sites keep whatever they last read from the Everyspace link until they read it again (it then answers
// "not found"); the host is told so before confirming. Not deployed by this change: it needs the owner to deploy it.
import { CORS, preflight } from '../_shared/cors.ts';

export type DeleteDeps = {
  /** The user a login token belongs to, or null if it is not a valid login. */
  userOf(authorization: string): Promise<{ id: string } | null>;
  /** Deletes that user (the service role is needed). */
  deleteUser(id: string): Promise<{ error: string | null }>;
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });

export async function handle(req: Request, deps: DeleteDeps): Promise<Response> {
  const pre = preflight(req); if (pre) return pre;
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });
  const auth = req.headers.get('authorization') ?? '';
  if (!/^Bearer\s+\S+$/i.test(auth)) return json(401, { error: 'Sign in first.' });
  const user = await deps.userOf(auth).catch(() => null);
  if (!user) return json(401, { error: 'Your session ended. Please sign in again.' });
  const body = await req.json().catch(() => ({}));
  if (body?.confirm !== 'DELETE') return json(400, { error: 'Type DELETE to confirm. Nothing was deleted.' });
  const { error } = await deps.deleteUser(user.id).catch((e) => ({ error: String(e?.message ?? e) }));
  if (error) { console.error('delete-account failed'); return json(500, { error: 'Everyspace could not delete the account. Nothing was deleted; try again in a minute.' }); }
  return json(200, { deleted: true });
}

// ---------------------------------------------------------------- production wiring (Deno only)

export function productionDeps(): DeleteDeps {
  // deno-lint-ignore no-explicit-any
  const D = (globalThis as any).Deno;
  // deno-lint-ignore no-explicit-any
  let admin: Promise<any> | null = null;
  const client = () => admin ??= import('npm:@supabase/supabase-js@2.45.4').then(({ createClient }) =>
    createClient(D.env.get('SUPABASE_URL')!, D.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } }));
  return {
    async userOf(authorization) {
      const { data, error } = await (await client()).auth.getUser(authorization.replace(/^Bearer\s+/i, ''));
      return error || !data?.user ? null : { id: data.user.id };
    },
    async deleteUser(id) {
      const { error } = await (await client()).auth.admin.deleteUser(id);
      return { error: error ? error.message : null };
    },
  };
}

const deno = (globalThis as { Deno?: { serve?: (h: (r: Request) => Promise<Response>) => unknown } }).Deno;
if (typeof deno?.serve === 'function') { const deps = productionDeps(); deno.serve((req) => handle(req, deps)); }
