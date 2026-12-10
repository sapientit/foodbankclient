import { describe, expect, it } from 'vitest';
import {
  byPickNumber,
  describeReadOnlySession,
  isSessionReadOnly,
  otherAnswer,
  parcelStatus,
  referralsAwaitingParcels,
  voucherInstructionLabel,
  withParcelPatched,
} from './run-session.logic';
import type { Parcel, SessionPickList } from './queries';

const BASE_PARCEL: Parcel = {
  id: 'parcel-1',
  referralId: 'referral-1',
  pickNumber: 1,
  refereeFirstName: 'Sam',
  refereeSurname: 'Taylor',
  isDelivery: false,
  adults: 1,
  children: 1,
  householdSize: 2,
  reviewedAt: null,
  attendance: 'pending',
  notes: null,
  picklistAdmin: null,
  firstTimeMarker: null,
  voucherInstruction: null,
  formId: null,
  answers: {},
  lines: [],
};

describe('isSessionReadOnly', () => {
  it('is a session still being run, or still waiting to be', () => {
    expect(isSessionReadOnly('planned')).toBe(false);
    expect(isSessionReadOnly('in_progress')).toBe(false);
  });

  it('covers the cancelled as well as the confirmed', () => {
    // The two are frozen for different reasons — one signed off, the other
    // never ran — but the server refuses the same writes on both, so a screen
    // that only checked for `confirmed` would offer a cancelled session
    // controls that can only fail.
    expect(isSessionReadOnly('confirmed')).toBe(true);
    expect(isSessionReadOnly('cancelled')).toBe(true);
  });
});

describe('describeReadOnlySession', () => {
  it('says nothing while the session can still be changed', () => {
    expect(describeReadOnlySession('planned')).toBeNull();
    expect(describeReadOnlySession('in_progress')).toBeNull();
  });

  it('gives the two frozen states their own reason', () => {
    const confirmed = describeReadOnlySession('confirmed');
    const cancelled = describeReadOnlySession('cancelled');

    expect(confirmed).toContain('completed');
    expect(cancelled).toContain('cancelled');
    expect(confirmed).not.toBe(cancelled);
  });
});

describe('parcelStatus', () => {
  it('reads "Attended" for a collection and "Delivered" for a delivery', () => {
    const collection: Parcel = { ...BASE_PARCEL, attendance: 'attended', isDelivery: false };
    const delivery: Parcel = { ...BASE_PARCEL, attendance: 'attended', isDelivery: true };

    expect(parcelStatus(collection)).toEqual({ state: 'attended', label: 'Attended' });
    expect(parcelStatus(delivery)).toEqual({ state: 'attended', label: 'Delivered' });
  });

  it('reads "No show" for a collection and "Not in" for a delivery', () => {
    const collection: Parcel = { ...BASE_PARCEL, attendance: 'no_show', isDelivery: false };
    const delivery: Parcel = { ...BASE_PARCEL, attendance: 'no_show', isDelivery: true };

    expect(parcelStatus(collection)).toEqual({ state: 'no_show', label: 'No show' });
    expect(parcelStatus(delivery)).toEqual({ state: 'no_show', label: 'Not in' });
  });

  it('is "To check" before a pick list has been reviewed, whichever way the outcome will go', () => {
    const parcel: Parcel = { ...BASE_PARCEL, attendance: 'pending', reviewedAt: null };

    expect(parcelStatus(parcel)).toEqual({ state: 'pending', label: 'To check' });
  });

  it('is "Checked" once reviewed but before an outcome is recorded', () => {
    const parcel: Parcel = {
      ...BASE_PARCEL,
      attendance: 'pending',
      reviewedAt: '2026-08-05T10:00:00.000Z',
    };

    expect(parcelStatus(parcel)).toEqual({ state: 'reviewed', label: 'Checked' });
  });
});

describe('otherAnswer', () => {
  it('is the answer to the referral form question keyed Other, trimmed', () => {
    expect(otherAnswer({ answers: { Other: '  Two cats \n' } })).toBe('Two cats');
  });

  it('is null where nothing was added', () => {
    expect(otherAnswer({ answers: {} })).toBeNull();
    expect(otherAnswer({ answers: { Other: '   ' } })).toBeNull();
  });

  it('never reads a value that is not text as an answer', () => {
    expect(otherAnswer({ answers: { Other: 3 } })).toBeNull();
    expect(otherAnswer({ answers: { Other: ['a'] } })).toBeNull();
  });

  it('does not confuse another question with the Other question', () => {
    expect(otherAnswer({ answers: { other: 'lower case', Pets: 'Other' } })).toBeNull();
  });
});

describe('voucherInstructionLabel', () => {
  it('uses the compact marker words, including Admin for an administrator referral', () => {
    expect(voucherInstructionLabel('provide_voucher')).toBe('Voucher');
    expect(voucherInstructionLabel('already_received')).toBe('Received');
    expect(voucherInstructionLabel('refer_to_admin')).toBe('Admin');
  });
});

describe('byPickNumber', () => {
  const household = (
    pickNumber: number | null,
    refereeSurname: string,
    refereeFirstName = 'A',
  ) => ({
    pickNumber,
    refereeFirstName,
    refereeSurname,
  });

  it('orders households by pick number rather than by name', () => {
    const sorted = byPickNumber([
      household(3, 'Adams'),
      household(1, 'Young'),
      household(2, 'Mills'),
    ]);
    expect(sorted.map((row) => row.pickNumber)).toEqual([1, 2, 3]);
  });

  it('puts households without a pick number last, by surname then first name', () => {
    const sorted = byPickNumber([
      household(null, 'Young'),
      household(2, 'Zane'),
      household(null, 'adams', 'Ruth'),
      household(null, 'Adams', 'Paul'),
      household(1, 'Bell'),
    ]);
    expect(sorted.map((row) => [row.pickNumber, row.refereeSurname, row.refereeFirstName])).toEqual(
      [
        [1, 'Bell', 'A'],
        [2, 'Zane', 'A'],
        [null, 'Adams', 'Paul'],
        [null, 'adams', 'Ruth'],
        [null, 'Young', 'A'],
      ],
    );
  });

  it('does not reorder the list it was given', () => {
    const rows = [household(2, 'B'), household(1, 'A')];
    byPickNumber(rows);
    expect(rows.map((row) => row.pickNumber)).toEqual([2, 1]);
  });
});

describe('referralsAwaitingParcels', () => {
  const referral = (id: string, status: string) => ({ id, status });

  it('names a referral holding a place that has no parcel on the list at all', () => {
    const referrals = [referral('r1', 'active'), referral('r2', 'active')];
    const parcels = [{ referralId: 'r1' }];

    expect(referralsAwaitingParcels(referrals, parcels)).toEqual([referral('r2', 'active')]);
  });

  it('does not name a referral that already has a parcel, cancelled included', () => {
    const referrals = [referral('r1', 'active')];
    const parcels = [{ referralId: 'r1' }];

    expect(referralsAwaitingParcels(referrals, parcels)).toEqual([]);
  });

  it('never names a referral that is not holding a place at all', () => {
    const referrals = [referral('r1', 'cancelled'), referral('r2', 'rejected')];

    expect(referralsAwaitingParcels(referrals, [])).toEqual([]);
  });

  it('covers every status that does hold a place: pending_review, active and reviewed', () => {
    const referrals = [
      referral('r1', 'pending_review'),
      referral('r2', 'active'),
      referral('r3', 'reviewed'),
    ];

    expect(referralsAwaitingParcels(referrals, [])).toEqual(referrals);
  });
});

describe('withParcelPatched', () => {
  const LIST: SessionPickList = {
    pickList: {
      id: 'pick-list-1',
      sessionId: 'session-1',
      status: 'draft',
      generatedAt: '2026-08-05T09:00:00.000Z',
      firstPrintedAt: null,
    },
    parcels: [
      BASE_PARCEL,
      { ...BASE_PARCEL, id: 'parcel-2', referralId: 'referral-2', pickNumber: 2 },
    ],
  };

  it('has nothing to patch when the list is not in the cache, and does not invent one', () => {
    expect(withParcelPatched(undefined, 'parcel-1', { attendance: 'attended' })).toBeUndefined();
  });

  it('changes only the named parcel, leaving its other fields and every other parcel as they were', () => {
    const patched = withParcelPatched(LIST, 'parcel-2', { attendance: 'no_show' });

    expect(patched?.parcels[1]).toEqual({
      ...LIST.parcels[1],
      attendance: 'no_show',
    });
    expect(patched?.parcels[0]).toBe(LIST.parcels[0]);
    expect(patched?.pickList).toBe(LIST.pickList);
    expect(patched?.parcels.map((parcel) => parcel.id)).toEqual(['parcel-1', 'parcel-2']);
  });

  it('records a review as the server timestamp without touching the outcome', () => {
    const patched = withParcelPatched(LIST, 'parcel-1', { reviewedAt: '2026-08-05T10:00:00.000Z' });

    expect(patched?.parcels[0]).toMatchObject({
      reviewedAt: '2026-08-05T10:00:00.000Z',
      attendance: 'pending',
    });
  });

  it('never mutates the cached list it was given', () => {
    const before = structuredClone(LIST);

    const patched = withParcelPatched(LIST, 'parcel-1', { attendance: 'attended' });

    expect(LIST).toEqual(before);
    expect(patched).not.toBe(LIST);
    expect(patched?.parcels).not.toBe(LIST.parcels);
  });

  it('leaves the parcels unchanged when the id is not on the list', () => {
    const patched = withParcelPatched(LIST, 'parcel-unknown', { attendance: 'attended' });

    expect(patched?.parcels).toEqual(LIST.parcels);
  });
});
