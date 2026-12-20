// AI manager, first slice: fixed rules, no model call, no cost. It only PROPOSES; the database decides, from the host's
// own permissions, whether a proposal waits for the host, runs at once (inside a limit the host set) or is refused.
// Nothing here sends, books, pays or changes anything. Off for every host until they turn it on.
//
// proposeActions(state) -> [{ action, space_id, payload, reason, figures, key }]
// outcome(permissions, proposal) -> 'blocked' | 'runs' | 'asks'   (the same rule the database applies; for the UI preview)

export const ACTIONS = ['reply_draft', 'send_message', 'price_change', 'accept_booking', 'decline_booking', 'cleaning_task', 'spend_money'];
export const LEVELS = ['never', 'ask', 'allowed'];
export const ACTION_LABELS = {
  reply_draft: 'Draft a reply to a guest',
  send_message: 'Send a message to a guest',
  price_change: 'Change a price',
  accept_booking: 'Accept a booking request',
  decline_booking: 'Decline a booking request',
  cleaning_task: 'Add a cleaning task',
  spend_money: 'Spend money',
};
export const defaultLevel = (action) => (action === 'spend_money' ? 'never' : 'ask');

const DAY = 86400000;
const overlaps = (a, b) => new Date(a.starts_at) < new Date(b.ends_at) && new Date(b.starts_at) < new Date(a.ends_at);
const live = (r) => r && r.status !== 'cancelled' && r.kind !== 'block';

/** What the host's permissions do with one proposal. Mirrors public.agent_propose. */
export function outcome(permissions, proposal) {
  const p = (permissions ?? []).find((x) => x.action === proposal.action);
  const level = p?.level ?? defaultLevel(proposal.action);
  if (level === 'never') return 'blocked';
  if (level === 'ask') return 'asks';
  const pay = proposal.payload ?? {};
  if (proposal.action === 'spend_money') return Number.isFinite(pay.amount_cents) && p?.limit_cents != null && pay.amount_cents <= p.limit_cents ? 'runs' : 'asks';
  if (proposal.action === 'price_change') {
    // measured from the current price and the proposed whole cents, never from a stated percentage (the database does the same)
    const from = pay.old_cents, to = pay.new_cents;
    if (!Number.isInteger(from) || from <= 0 || !Number.isInteger(to) || to <= 0) return 'asks';
    return p?.limit_pct == null || Math.abs(to - from) * 100 <= p.limit_pct * from ? 'runs' : 'asks';
  }
  return 'runs';
}

/**
 * The rules. state = { now, spaces: [{id, title}], holds: [{id, space_id, channel, starts_at, ends_at, status, guest_label}],
 *   reservations: [{id, space_id, channel, starts_at, ends_at, status, kind}], messages: [{id, space_id, direction, created_at, thread}],
 *   prices: [{space_id, unit, amount_cents, rule_type}] }
 * Free text never carries a figure: every number is in payload/figures, where the host sees where it came from.
 */
export function proposeActions(state) {
  const now = new Date(state.now ?? Date.now());
  const spaces = new Map((state.spaces ?? []).map((s) => [s.id, s]));
  const name = (id) => spaces.get(id)?.title ?? 'this space';
  const reservations = (state.reservations ?? []).filter(live);
  const out = [];

  // 1. A guest wrote and nobody answered: draft a reply (a draft only; sending is a separate permission).
  const threads = new Map();
  for (const m of state.messages ?? []) {
    const k = m.thread ?? m.space_id;
    const t = threads.get(k);
    if (!t || new Date(m.created_at) > new Date(t.created_at)) threads.set(k, m);
  }
  for (const m of threads.values()) {
    if (m.direction !== 'inbound') continue;
    out.push({ action: 'reply_draft', space_id: m.space_id, key: `reply:${m.id}`,
      payload: { message_id: m.id, text: `Thanks for your message about ${name(m.space_id)}. I'll check and get back to you shortly.` },
      figures: {}, reason: 'A guest wrote and has no answer yet.' });
  }

  // 2. Requests being held: accept when the guard cleared them, decline when they clash with a booking.
  for (const h of state.holds ?? []) {
    if (!['holding', 'safe'].includes(h.status) || new Date(h.expires_at ?? now.getTime() + DAY) <= now) continue;
    const clash = reservations.find((r) => r.space_id === h.space_id && overlaps(r, h));
    if (clash) {
      out.push({ action: 'decline_booking', space_id: h.space_id, key: `decline:${h.id}`, payload: { hold_id: h.id },
        figures: { clashing_channel: clash.channel }, reason: 'These dates are already booked on another site.' });
    } else if (h.status === 'safe') {
      out.push({ action: 'accept_booking', space_id: h.space_id, key: `accept:${h.id}`, payload: { hold_id: h.id },
        figures: {}, reason: 'The dates are free on every connected calendar and closed on the instant-book site.' });
    }
  }

  // 3. Every stay that ends in the next 7 days gets a turnover clean at check-out.
  for (const r of reservations) {
    const end = new Date(r.ends_at);
    if (end <= now || end - now > 7 * DAY) continue;
    out.push({ action: 'cleaning_task', space_id: r.space_id, key: `clean:${r.id}`,
      payload: { title: `Turnover clean: ${name(r.space_id)}`, due_at: end.toISOString(), reservation_id: r.id },
      figures: {}, reason: 'A stay ends then; the next guest needs a clean space.' });
  }

  // 4. Nights still open in the next 7 days on a space with a nightly price: suggest 10% off for those nights only.
  for (const p of state.prices ?? []) {
    if (p.unit !== 'night' || p.rule_type !== 'base' || !(p.amount_cents > 0)) continue;
    const open = [];
    for (let d = 1; d <= 7; d++) {
      const s = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + d));
      const night = { starts_at: s.toISOString(), ends_at: new Date(s.getTime() + DAY).toISOString() };
      if (!reservations.some((r) => r.space_id === p.space_id && overlaps(r, night))) open.push(s.toISOString().slice(0, 10));
    }
    if (open.length < 3) continue;
    const newCents = Math.round((p.amount_cents * 0.9) / 100) * 100;
    out.push({ action: 'price_change', space_id: p.space_id, key: `price:${p.space_id}:${open[0]}:${open[open.length - 1]}`,
      payload: { unit: 'night', change_pct: Math.round(((newCents - p.amount_cents) * 100000) / p.amount_cents) / 1000, old_cents: p.amount_cents, new_cents: newCents, starts_on: open[0], ends_on: open[open.length - 1] },
      figures: { open_nights: open.length, of_nights: 7, source: 'your own base price' },
      reason: 'Several of the next seven nights are still open. A lower price for those nights only may fill some of them.' });
  }
  return out;
}
