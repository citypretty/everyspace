// The status machine, for code that wants to know before asking. The database trigger (call_booking.status_allowed) is the one that
// decides; a test keeps the two identical. "Another time" is `declined` with the reason `reschedule_offered`.
export const STATUSES = ['held', 'requested', 'accepted', 'done', 'no_show', 'declined', 'expired', 'cancelled'] as const;
export type Status = typeof STATUSES[number];

const NEXT: Record<Status, readonly Status[]> = {
  held: ['requested', 'expired', 'cancelled'],
  requested: ['accepted', 'declined', 'expired', 'cancelled'],
  accepted: ['done', 'no_show', 'cancelled'],
  done: [], no_show: [], declined: [], expired: [], cancelled: [],
};
export const canChange = (from: Status, to: Status) => NEXT[from].includes(to);

type Rebookable = { status: Status; reason: string | null; requested_at: string | null; rebooked: boolean };
export const canRebook = (b: Rebookable) => !b.rebooked && !!b.requested_at
  && (['requested', 'accepted', 'expired'].includes(b.status) || (b.status === 'declined' && b.reason === 'reschedule_offered'));
