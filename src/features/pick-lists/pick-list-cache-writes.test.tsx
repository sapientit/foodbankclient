import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, delay, http } from 'msw';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { server } from '../../../test/msw/server';
import { renderApp } from '../../../test/render-app';
import type { ConfigurationRelease } from '../configuration-releases/queries';
import rawFormConfig from '../referrals/referral-form.config.json';
import type { Session } from '../sessions/queries';
import { pickListKeys } from './keys';
import type { Parcel, PickList, SessionPickList } from './queries';

/**
 * The most expensive read the API has is a session's pick list — every parcel
 * and every line — so a mutation that already holds the server's answer writes
 * it into the cache instead of asking for the list again. Each test here counts
 * the `GET` per handler and asserts it does not grow.
 *
 * Every one is built with the app's real `staleTime` (60 s), not `renderApp`'s
 * zero. At zero a remount refetches regardless, and "no further read" would be
 * unprovable; with it, the only thing that can send a `GET` is the code under
 * test asking for one.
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

const REVIEWED_AT = '2026-08-05T10:00:00.000Z';

const PARCEL: Parcel = {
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
  formId: FORM_ID,
  answers: {},
  lines: [
    {
      stockItemId: 'stock-1',
      name: 'Baked beans',
      description: 'In tomato sauce',
      shelfNumber: 'A2',
      quantity: 2,
    },
  ],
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

function cachingClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 60_000, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

/** Lets a request that should NOT happen have the time to, before it is concluded it did not. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100));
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
    http.get('/api/v1/referrals', () => HttpResponse.json({ referrals: [] })),
    http.get('/api/v1/configuration-releases/bulk', () =>
      HttpResponse.json({ releases: [RELEASE] }),
    ),
    http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
    http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
      HttpResponse.json({ sessionId: SESSION_ID, unreadTotal: 0, households: [] }),
    ),
    http.get('/api/v1/stock/items', () =>
      HttpResponse.json({
        items: [
          {
            id: 'stock-1',
            name: 'Baked beans',
            category: 'Tinned goods',
            description: 'In tomato sauce',
            shelfNumber: 'A2',
            lowStockThreshold: null,
            groupingId: null,
            unitsPerPack: null,
            packUnitLabel: null,
            isActive: true,
          },
        ],
      }),
    ),
  );
});

describe('recording attendance on the Clients tab', () => {
  it('shows each outcome from the server’s answer without reading the session’s pick list again', async () => {
    let attendance: Parcel['attendance'] = 'pending';
    let pickListReads = 0;
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () => {
        pickListReads += 1;
        return HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, reviewedAt: REVIEWED_AT, attendance }],
        });
      }),
      http.post('/api/v1/parcels/:id/attendance', async ({ request }) => {
        const body = (await request.json()) as { attendance: 'attended' | 'no_show' };
        attendance = body.attendance;
        return HttpResponse.json({
          id: PARCEL.id,
          attendance,
          stockMoved: true,
          alreadyRecorded: false,
        });
      }),
    );

    renderApp(`/run-sessions/${SESSION_ID}`, cachingClient());
    const user = userEvent.setup();

    const attended = await screen.findByRole('button', {
      name: 'Attended — pick #1, Sam Taylor',
    });
    await settle();
    const readsBefore = pickListReads;

    await user.click(attended);

    // The status cell is a span; the button of the same words is not.
    await waitFor(() => {
      expect(screen.getByText('Attended', { selector: 'span' })).toBeInTheDocument();
    });

    // Taking it back is the other outcome, and shows too.
    await user.click(screen.getByRole('button', { name: 'No show — pick #1, Sam Taylor' }));
    await waitFor(() => {
      expect(screen.getByText('No show', { selector: 'span' })).toBeInTheDocument();
    });
    expect(screen.queryByText('Attended', { selector: 'span' })).toBeNull();

    await settle();
    expect(pickListReads).toBe(readsBefore);
  });
});

describe('reviewing a household on its own screen', () => {
  function serveParcel(options: { onRead: () => void; reviewed: () => boolean }) {
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () => {
        options.onRead();
        return HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, reviewedAt: options.reviewed() ? REVIEWED_AT : null }],
        });
      }),
    );
  }

  it('marks the household checked from the server’s answer without reading the pick list again', async () => {
    let reviewed = false;
    let pickListReads = 0;
    serveParcel({
      onRead: () => {
        pickListReads += 1;
      },
      reviewed: () => reviewed,
    });
    server.use(
      http.post('/api/v1/parcels/:id/review', () => {
        reviewed = true;
        return HttpResponse.json({ id: PARCEL.id, reviewedAt: REVIEWED_AT });
      }),
    );

    const { queryClient } = renderApp(
      `/run-sessions/${SESSION_ID}/clients/${PARCEL.id}`,
      cachingClient(),
    );
    const user = userEvent.setup();

    const mark = await screen.findByRole('button', { name: 'Mark as checked' });
    await settle();
    const readsBefore = pickListReads;

    await user.click(mark);

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Mark as checked' })).toBeNull();
    });
    expect(
      queryClient.getQueryData<SessionPickList>(pickListKeys.session(SESSION_ID))?.parcels[0]
        ?.reviewedAt,
    ).toBe(REVIEWED_AT);
    await settle();
    expect(pickListReads).toBe(readsBefore);
  });

  it('still ends with the household checked when saving unsaved line edits first starts a read that the review overtakes', async () => {
    let reviewed = false;
    let pickListReads = 0;
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', async () => {
        pickListReads += 1;
        // The answer is what the server held when the request arrived, and it
        // is delivered late — as a real read racing the review would be.
        const reviewedWhenAsked = reviewed;
        if (pickListReads > 1 && !reviewedWhenAsked) await delay(250);
        return HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, reviewedAt: reviewedWhenAsked ? REVIEWED_AT : null }],
        });
      }),
      http.put('/api/v1/parcels/:id/lines', () => new HttpResponse(null, { status: 204 })),
      http.post('/api/v1/parcels/:id/review', () => {
        reviewed = true;
        return HttpResponse.json({ id: PARCEL.id, reviewedAt: REVIEWED_AT });
      }),
    );

    renderApp(`/run-sessions/${SESSION_ID}/clients/${PARCEL.id}`, cachingClient());
    const user = userEvent.setup();

    await user.click(await screen.findByRole('spinbutton', { name: /Baked beans/ }));
    await user.keyboard('{Control>}a{/Control}3');
    await user.click(screen.getByRole('button', { name: 'Mark as checked' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Mark as checked' })).toBeNull();
    });
    // Longer than the held read: were the patch written over it, the older
    // answer would land now and put the button back.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(screen.queryByRole('button', { name: 'Mark as checked' })).toBeNull();
    expect(reviewed).toBe(true);
  });
});

describe('marking a text conversation read', () => {
  it('re-reads the text message counts but never the session’s pick list', async () => {
    let pickListReads = 0;
    let summaryReads = 0;
    let unread = 1;
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () => {
        pickListReads += 1;
        return HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] });
      }),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () => {
        summaryReads += 1;
        return HttpResponse.json({
          sessionId: SESSION_ID,
          unreadTotal: unread,
          households: [{ referralId: PARCEL.referralId, messageCount: 1, unreadCount: unread }],
        });
      }),
      http.get('/api/v1/referrals/:id/sms-messages', () =>
        HttpResponse.json({
          referralId: PARCEL.referralId,
          messages: [
            {
              id: 'sms-1',
              referralId: PARCEL.referralId,
              kind: 'household_reply',
              body: 'Running late',
              occurredAt: '2026-08-06T09:00:00.000Z',
              readAt: null,
              simulated: false,
            },
          ],
        }),
      ),
      http.post('/api/v1/referrals/:id/sms-messages/read', () => {
        unread = 0;
        return HttpResponse.json({ markedRead: 1 });
      }),
    );

    renderApp(`/run-sessions/${SESSION_ID}/messages`, cachingClient());
    const user = userEvent.setup();

    const conversation = await screen.findByText(/Sam Taylor: 1 message, 1 unread/);
    await settle();
    const pickListReadsBefore = pickListReads;
    const summaryReadsBefore = summaryReads;

    await user.click(conversation);

    // The counts did go stale and were re-read — so the invalidation fired and
    // had its chance to take the pick list with it.
    expect(await screen.findByText(/Sam Taylor: 1 message$/)).toBeInTheDocument();
    expect(summaryReads).toBeGreaterThan(summaryReadsBefore);
    await settle();
    expect(pickListReads).toBe(pickListReadsBefore);
  });
});

describe('recording a print', () => {
  it('shows the recorded print from the server’s answer without reading the pick list or the sheets again', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    onTestFinished(() => {
      printSpy.mockRestore();
    });
    const PRINTED_AT = '2026-08-06T09:30:00.000Z';
    const printed: PickList = { ...PICK_LIST, status: 'printed', firstPrintedAt: PRINTED_AT };
    let marked = false;
    let pickListReads = 0;
    let sheetReads = 0;
    // The reads made by the time the print was recorded: anything after is
    // the recording asking again. Counted at the POST, not after the cache
    // changes, because a refetch would also have changed the cache.
    let readsAtPost: { pickList: number; sheets: number } | undefined;
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () => {
        pickListReads += 1;
        return HttpResponse.json({
          pickList: marked ? printed : PICK_LIST,
          parcels: [{ ...PARCEL, reviewedAt: REVIEWED_AT }],
        });
      }),
      http.get('/api/v1/pick-lists/:id/print', () => {
        sheetReads += 1;
        return HttpResponse.json({
          pickList: marked ? printed : PICK_LIST,
          parcels: [
            {
              pickNumber: 1,
              refereeFirstName: 'Sam',
              refereeSurname: 'Taylor',
              isDelivery: false,
              deliveryAddress: null,
              deliveryPostcode: null,
              deliveryPhone: null,
              notes: null,
              lines: [],
            },
          ],
        });
      }),
      http.post('/api/v1/pick-lists/:id/print', () => {
        marked = true;
        readsAtPost = { pickList: pickListReads, sheets: sheetReads };
        return HttpResponse.json(printed);
      }),
    );

    const { queryClient } = renderApp(`/run-sessions/${SESSION_ID}/print`, cachingClient());

    await waitFor(() => {
      expect(printSpy).toHaveBeenCalledOnce();
    });
    await waitFor(() => {
      expect(
        queryClient.getQueryData<SessionPickList>(pickListKeys.session(SESSION_ID))?.pickList
          .firstPrintedAt,
      ).toBe(PRINTED_AT);
    });
    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ pickList: PickList }>(pickListKeys.print(PICK_LIST.id))?.pickList
          .firstPrintedAt,
      ).toBe(PRINTED_AT);
    });

    await settle();
    expect(readsAtPost).toBeDefined();
    expect(pickListReads).toBe(readsAtPost?.pickList);
    expect(sheetReads).toBe(readsAtPost?.sheets);
  });
});
