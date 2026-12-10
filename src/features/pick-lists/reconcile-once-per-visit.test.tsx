import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../../test/msw/server';
import { renderApp } from '../../../test/render-app';
import type { ConfigurationRelease } from '../configuration-releases/queries';
import rawFormConfig from '../referrals/referral-form.config.json';
import type { Referral } from '../referrals/queries';
import type { Session } from '../sessions/queries';
import type { Parcel, PickList } from './queries';

/**
 * `screenDetails.md`, "Session processing": moving between a session's tabs is
 * not opening it again. Coming back to the Clients tab must not `POST` the
 * pick list and read it afresh — but a household joining the session in the
 * meantime still must.
 *
 * Built with the app's real `staleTime`, not `renderApp`'s zero: the screen's
 * own `GET` is cached, and at zero every remount would refetch whether or not
 * the screen asked, which would make the request counts below meaningless.
 */

vi.mock('./preference-rules.config.json', () => ({ default: { rules: [] } }));

const SESSION_ID = 'session-1';
const FORM_ID = 'form-1';

const SESSION: Session = {
  id: SESSION_ID,
  sessionDate: '2099-08-06',
  startTime: '10:00',
  startsAtUtc: '2099-08-06T09:00:00.000Z',
  durationMinutes: 90,
  location: 'St Mary’s Hall',
  deliveryWindowStart: null,
  deliveryWindowEnd: null,
  deliveryCapacity: 0,
  deliveryBooked: 0,
  capacity: 25,
  booked: 1,
  status: 'planned',
  cancelledReason: null,
  isCustomised: false,
  recurringSessionId: null,
  occurrenceDate: null,
};

const PICK_LIST: PickList = {
  id: 'pick-list-1',
  sessionId: SESSION_ID,
  status: 'draft',
  generatedAt: '2026-08-05T09:00:00.000Z',
  firstPrintedAt: null,
};

const RELEASE: ConfigurationRelease = {
  formId: FORM_ID,
  status: 'published',
  questionnaireHash: 'hash',
  rulesHash: 'hash',
  generationId: 'gen-1',
  generatedAt: '2026-01-01T00:00:00.000Z',
  sourceWorkbookId: 'workbook-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  createdByUserId: null,
  publishedAt: '2026-01-01T00:00:00.000Z',
  publishedByUserId: null,
  questionnaire: JSON.stringify(rawFormConfig),
  rules: JSON.stringify({ rules: [] }),
};

function referral(id: string, first: string, surname: string): Referral {
  return {
    id,
    sessionId: SESSION_ID,
    formId: FORM_ID,
    status: 'active',
    referredAt: '2099-08-01T10:00:00.000Z',
    adults: 1,
    children: 0,
    householdSize: 1,
    isDelivery: false,
    collectionMethod: 'collection',
    needsFuelHelp: false,
    referrerOrganisation: 'Riverside Church',
    referrerName: 'Sam Referrer',
    refereeFirstName: first,
    refereeSurname: surname,
    refereeDateOfBirth: '1985-03-12',
    refereeAddress: '1 Elm Street',
    refereePostcode: 'AB1 2CD',
    refereePhone: null,
    answers: {},
    reasonId: 'q1',
    referrerEmail: 'referrer@riverside.org',
    referrerPhone: null,
    reviewComment: null,
    repeatReferrals: { count: 0, mostRecentSessionDate: null },
  };
}

function parcelFor(referralId: string, pickNumber: number, first: string, surname: string): Parcel {
  return {
    id: `parcel-${String(pickNumber)}`,
    referralId,
    pickNumber,
    refereeFirstName: first,
    refereeSurname: surname,
    isDelivery: false,
    adults: 1,
    children: 0,
    householdSize: 1,
    reviewedAt: null,
    attendance: 'pending',
    notes: null,
    picklistAdmin: null,
    firstTimeMarker: null,
    voucherInstruction: null,
    formId: FORM_ID,
    answers: {},
    lines: [],
  };
}

/** The app's real staleTime; retries off because every assertion is on the first answer. */
function cachingClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 60_000, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

beforeEach(() => {
  server.use(
    http.post('/api/v1/auth/refresh', () =>
      HttpResponse.json({
        accessToken: 'fresh-token',
        expiresAt: Math.floor(Date.now() / 1000) + 900,
        user: { id: 'u3', email: 'lead@x.com', displayName: 'Ada Lead', role: 'team_lead' },
      }),
    ),
    http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
    http.get('/api/v1/configuration-releases/bulk', () =>
      HttpResponse.json({ releases: [RELEASE] }),
    ),
    http.get('/api/v1/stock/items', () => HttpResponse.json({ items: [] })),
    http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
      HttpResponse.json({ sessionId: SESSION_ID, unreadTotal: 0, households: [] }),
    ),
  );
});

describe('the Clients tab across a visit to a session', () => {
  it('reconciles a session once on the way in, not again on coming back from another of its tabs', async () => {
    const referrals = [referral('referral-1', 'Sam', 'Taylor')];
    let posts = 0;
    let gets = 0;
    server.use(
      http.get('/api/v1/referrals', () => HttpResponse.json({ referrals })),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => {
        posts += 1;
        return HttpResponse.json(PICK_LIST);
      }),
      http.get('/api/v1/sessions/:sessionId/pick-list', () => {
        gets += 1;
        return HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [parcelFor('referral-1', 1, 'Sam', 'Taylor')],
        });
      }),
    );

    renderApp(`/run-sessions/${SESSION_ID}`, cachingClient());
    const user = userEvent.setup();

    expect(await screen.findByRole('cell', { name: 'Sam Taylor' })).toBeInTheDocument();
    expect(posts).toBe(1);

    await user.click(screen.getByRole('link', { name: /^Text messages/ }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Text messages' }),
    ).toBeInTheDocument();
    const getsBeforeReturn = gets;

    await user.click(screen.getByRole('link', { name: 'Clients' }));

    // The list is on screen again, straight from the visit's own cache…
    expect(await screen.findByRole('cell', { name: 'Sam Taylor' })).toBeInTheDocument();
    // …and neither the POST nor the pick-list read was sent a second time. The
    // referrals refetch on mount (staleTime 0 by design), so give the effect
    // its chance to fire before concluding that it did not.
    await waitFor(() => {
      expect(screen.getByRole('table', { name: 'Clients on this session' })).toBeInTheDocument();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posts).toBe(1);
    expect(gets).toBe(getsBeforeReturn);
  });

  it('reconciles again on coming back once a household has joined the session meanwhile', async () => {
    let referrals = [referral('referral-1', 'Sam', 'Taylor')];
    let parcels = [parcelFor('referral-1', 1, 'Sam', 'Taylor')];
    let posts = 0;
    server.use(
      http.get('/api/v1/referrals', () => HttpResponse.json({ referrals })),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => {
        posts += 1;
        parcels = [
          parcelFor('referral-1', 1, 'Sam', 'Taylor'),
          ...(referrals.length > 1 ? [parcelFor('referral-2', 2, 'Jo', 'Webb')] : []),
        ];
        return HttpResponse.json(PICK_LIST);
      }),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels }),
      ),
    );

    renderApp(`/run-sessions/${SESSION_ID}`, cachingClient());
    const user = userEvent.setup();

    expect(await screen.findByRole('cell', { name: 'Sam Taylor' })).toBeInTheDocument();
    expect(posts).toBe(1);

    await user.click(screen.getByRole('link', { name: /^Text messages/ }));
    await screen.findByRole('heading', { level: 1, name: 'Text messages' });

    referrals = [referral('referral-1', 'Sam', 'Taylor'), referral('referral-2', 'Jo', 'Webb')];
    await user.click(screen.getByRole('link', { name: 'Clients' }));

    // The new household has a parcel only because the second POST was sent and
    // its answer read; a screen that skipped it would show Sam alone.
    expect(await screen.findByRole('cell', { name: 'Jo Webb' })).toBeInTheDocument();
    expect(posts).toBe(2);
  });
});
