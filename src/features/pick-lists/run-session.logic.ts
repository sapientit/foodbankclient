import type { SessionStatus } from '../sessions/keys';
import type { Parcel, SessionPickList } from './queries';

/**
 * Whether a session is finished with, and every run-session screen is therefore
 * a record of what happened rather than a place to change it.
 *
 * **One named rule, threaded as a boolean.** The screens used to pass
 * `sessionStatus` around and compare it to `'confirmed'` in five places; each
 * of those was a place to forget the second status. A cancelled session is
 * frozen for a different reason — it is not being run — but the screens treat
 * it identically, and the server refuses the same writes either way.
 *
 * **The controls are absent, not disabled.** After
 * `POST /sessions/{id}/confirm` every write behind these screens is a `409` with
 * no override, and `API.md` is explicit that a screen should make that
 * impossible rather than let somebody attempt it and be refused. A greyed-out
 * button on a session from three weeks ago is an invitation to wonder what is
 * wrong with the app.
 *
 * No React, no fetching, tested directly.
 */
export function isSessionReadOnly(status: SessionStatus): boolean {
  return status === 'confirmed' || status === 'cancelled';
}

/**
 * Why the screen cannot be changed, in one sentence, or `null` while it can.
 *
 * The two reasons are genuinely different and a team lead deserves to be told
 * which: a confirmed session has been signed off and its stock figures must not
 * move, a cancelled one never ran at all.
 */
export function describeReadOnlySession(status: SessionStatus): string | null {
  if (status === 'confirmed') {
    return 'This session has been completed and signed off. It is shown as a record of what happened and cannot be changed.';
  }
  if (status === 'cancelled') {
    return 'This session was cancelled, so it did not run and nothing on it can be changed.';
  }
  return null;
}

/** A delivery is attended by being delivered, and missed by nobody being in. */
export function attendedLabel(parcel: Parcel): string {
  return parcel.isDelivery ? 'Delivered' : 'Attended';
}

export function missedLabel(parcel: Parcel): string {
  return parcel.isDelivery ? 'Not in' : 'No show';
}

/**
 * The referral form's `Other` question — "Any additional information?" — which
 * the Client List and the Run sheet both show as `Referrer
 * comments`. Its key is frozen (`referral-answer-keys.frozen.ts`), so it reads
 * the same under every release.
 */
export const OTHER_ANSWER_KEY = 'Other';

/** What the referrer added in their own words, or `null` where nothing was. */
export function otherAnswer(holder: {
  readonly answers: Readonly<Record<string, unknown>>;
}): string | null {
  const value = holder.answers[OTHER_ANSWER_KEY];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** The words the `First?` column shows — `screenDetails.md`, "#Christmas vouchers". */
export const FIRST_TIME_MARKER: Record<Exclude<Parcel['firstTimeMarker'], null>, string> = {
  first_time: 'First time',
  admin: 'Admin',
};

export function voucherInstructionLabel(
  instruction: Exclude<Parcel['voucherInstruction'], null>,
): string {
  if (instruction === 'provide_voucher') return 'Voucher';
  if (instruction === 'already_received') return 'Received';
  return 'Admin';
}

/**
 * How far along a client is, as the word the client list shows and a state the
 * badge is drawn from.
 *
 * **The four words are `screenDetails.md`'s, not this screen's**: To
 * check, Checked, and then Attended/Delivered or No Show/Not in.
 * They are what a team lead is told to look for, so they are quoted rather than
 * paraphrased.
 *
 * `state` exists so the badge can be styled without matching on display text —
 * colour is never the only signal here, but a rule keyed on an English sentence
 * breaks the day a delivery reads `Delivered` instead of `Attended`.
 *
 * A cancelled parcel is not a client and never reaches this: the list filters
 * it out first. See `isCurrentParcel`.
 */
export type ParcelState = 'pending' | 'reviewed' | 'attended' | 'no_show';

export function parcelStatus(parcel: Parcel): {
  readonly state: ParcelState;
  readonly label: string;
} {
  if (parcel.attendance === 'attended') return { state: 'attended', label: attendedLabel(parcel) };
  if (parcel.attendance === 'no_show') return { state: 'no_show', label: missedLabel(parcel) };
  if (parcel.reviewedAt === null) return { state: 'pending', label: 'To check' };
  return { state: 'reviewed', label: 'Checked' };
}

/**
 * Parcels are immutable operational snapshots, so cancelling a referral does
 * not delete its rows. The API marks that snapshot as cancelled; it must no
 * longer become a client, a print gate, or an SMS conversation.
 */
export function isCurrentParcel(parcel: Parcel): boolean {
  return parcel.attendance !== 'cancelled';
}

/**
 * Whether the session is ready to print — every current parcel reviewed.
 * Shared by the Clients tab (to gate Stock check) and the tab strip (to gate
 * the Print all pick lists tab), so the two can never disagree about it.
 */
export function allParcelsReviewed(parcels: readonly Parcel[]): boolean {
  return parcels.every((parcel) => parcel.reviewedAt !== null);
}

/**
 * The server now defers creating a parcel for a referral it has not been
 * given preferences for (`referralsAwaitingPreferences` on generate/
 * reconcile), rather than creating one without them — see
 * `release-pick-list.logic.ts`'s own comment. `Parcel`-only checks like
 * `allParcelsReviewed` above cannot see a referral in that state at all: it
 * is simply absent from `parcels`, so "every parcel is reviewed" is true
 * whether or not everybody holding a place actually has one yet.
 *
 * A structural parameter type, not `Referral` itself, per
 * `.claude/rules/api-contract.md` — this stays testable with a plain object
 * and never needs `src/api/schema`.
 */
const HOLDS_A_PLACE = new Set(['pending_review', 'active', 'reviewed']);

export function referralsAwaitingParcels<
  T extends { readonly id: string; readonly status: string },
>(referrals: readonly T[], parcels: readonly { readonly referralId: string }[]): readonly T[] {
  const parceled = new Set(parcels.map((parcel) => parcel.referralId));
  return referrals.filter(
    (referral) => HOLDS_A_PLACE.has(referral.status) && !parceled.has(referral.id),
  );
}

/**
 * Why an unavailable session-wide control cannot be used yet, in the team
 * lead's own words. One copy, so the persistent sentence on the Clients tab
 * and the toast a control's own tab or button repeats on a press can never
 * read differently for the same reason.
 */
export const PRINT_UNAVAILABLE_REASON = 'Check every pick list before printing.';
export const STOCK_CHECK_UNAVAILABLE_REASON =
  'Check every pick list before the stock check — until then the quantities are still moving.';
export const COMPLETE_SESSION_UNAVAILABLE_REASON =
  'Record an outcome for every client before completing session.';
export const COMPLETE_SESSION_AWAITING_PARCELS_REASON =
  'One or more clients do not have a pick list yet — reopen this tab to try again.';

const NAME_ORDER = new Intl.Collator('en-GB', { sensitivity: 'base' });

/**
 * The referral-details list in pick-number order, so it reads in the same
 * order as the picking sheets. A household with no pick number yet comes after
 * every one with a number, by surname then first name: the contract promises
 * no order of its own. `screenDetails.md`, "#Session processing".
 */
export function byPickNumber<
  T extends {
    readonly pickNumber: number | null;
    readonly refereeFirstName: string | null;
    readonly refereeSurname: string | null;
  },
>(referrals: readonly T[]): T[] {
  return [...referrals].sort((a, b) => {
    if (a.pickNumber !== null && b.pickNumber !== null) return a.pickNumber - b.pickNumber;
    if (a.pickNumber !== null) return -1;
    if (b.pickNumber !== null) return 1;
    return (
      NAME_ORDER.compare(a.refereeSurname ?? '', b.refereeSurname ?? '') ||
      NAME_ORDER.compare(a.refereeFirstName ?? '', b.refereeFirstName ?? '')
    );
  });
}

/**
 * The session's pick list with one parcel's fields replaced, or `undefined`
 * when there is nothing cached to patch.
 *
 * Reviewing a parcel or recording its outcome changes that parcel and nothing
 * else on the list, and the server's answer says exactly how. Writing it into
 * the cache saves re-reading the whole session — every parcel and every line —
 * after each tap. The cost is that a tap no longer also happens to pick up
 * another volunteer's changes; those arrive when the screen is next opened
 * (`screenDetails.md`, "Session processing").
 */
export function withParcelPatched(
  list: SessionPickList | undefined,
  parcelId: string,
  patch: Partial<Pick<Parcel, 'reviewedAt' | 'attendance'>>,
): SessionPickList | undefined {
  if (list === undefined) return undefined;
  return {
    ...list,
    parcels: list.parcels.map((parcel) =>
      parcel.id === parcelId ? { ...parcel, ...patch } : parcel,
    ),
  };
}
