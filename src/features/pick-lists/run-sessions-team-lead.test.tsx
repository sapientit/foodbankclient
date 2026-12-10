import { act, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { server } from '../../../test/msw/server';
import { renderApp } from '../../../test/render-app';
import type { ConfigurationRelease } from '../configuration-releases/queries';
import rawFormConfig from '../referrals/referral-form.config.json';
import type { Session } from '../sessions/queries';
import { sessionKeys } from '../sessions/keys';
import { referralKeys } from '../referrals/keys';
import type { Parcel, PickList } from './queries';
import { PRINT_UNAVAILABLE_REASON } from './run-session.logic';

// These route tests exercise the team-lead workflow against a deliberately
// small stock fixture. The shipped rules are separately unit-tested with their
// own matching catalogue; loading them here would make unrelated navigation
// assertions depend on every maintained stock name.
vi.mock('./preference-rules.config.json', () => ({ default: { rules: [] } }));

const RELEASES_BULK = '/api/v1/configuration-releases/bulk';

/**
 * Every referral and parcel fixture in this file carries this `formId`. Its
 * questionnaire is the shipped `referral-form.config.json` verbatim — so
 * `Allergies`/`Pulses` are still recognised, pick-list-information questions —
 * and its rules match this file's own mocked bundled config: empty, so a
 * generation assertion here is never about which rules fired.
 */
const FORM_ID = 'form-1';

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

/**
 * A team lead starts their shift in the operational view. The screen creates
 * or reconciles its session pick list before it shows a household; it must not
 * send them to the administrator's referral or session-maintenance screens.
 */

const SESSION: Session = {
  id: 'session-1',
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
  sessionId: SESSION.id,
  status: 'draft',
  generatedAt: '2026-08-05T09:00:00.000Z',
  firstPrintedAt: null,
};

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
  answers: {
    Allergies: 'Gluten-free food for one person',
    Pulses: 'Vegetarian',
    'Household Components': { '0-2': { male: 1 }, 'working-age': { 'non-binary': 1 } },
  },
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

beforeEach(() => {
  server.use(
    http.post('/api/v1/auth/refresh', () =>
      HttpResponse.json({
        accessToken: 'fresh-token',
        expiresAt: Math.floor(Date.now() / 1000) + 900,
        user: { id: 'u3', email: 'lead@x.com', displayName: 'Ada Lead', role: 'team_lead' },
      }),
    ),
    // Every run-session screen now reads the session itself, because whether it
    // is finished with is what decides between a workspace and a record. A test
    // that needs a different status still overrides this with its own handler.
    http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
    http.get('/api/v1/referrals', () => HttpResponse.json({ referrals: [] })),
    http.get(RELEASES_BULK, () => HttpResponse.json({ releases: [RELEASE] })),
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

describe('a team lead running a session', () => {
  it('keeps session controls and their explanations separate from the client list', async () => {
    server.use(
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    const actions = await screen.findByRole('region', { name: 'Session actions' });
    const clients = screen.getByRole('region', { name: 'Clients' });

    expect(actions).not.toContainElement(clients);
    expect(clients).not.toContainElement(actions);
    expect(within(actions).getByRole('button', { name: 'Send SMS reminders' })).toBeInTheDocument();
    expect(within(actions).getByText(PRINT_UNAVAILABLE_REASON)).toBeInTheDocument();
    expect(
      within(clients).getByRole('table', { name: 'Clients on this session' }),
    ).toBeInTheDocument();
    expect(within(clients).getByRole('link', { name: 'Check pick list' })).toBeInTheDocument();
  });

  it('sends reminders from the Clients tab without leaving the run session screen', async () => {
    let sent = 0;
    server.use(
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/sessions/:sessionId/sms-reminders', () => {
        sent += 1;
        return HttpResponse.json({ reminded: 1, simulated: 1, failed: 0, alreadyReminded: 0 });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Send SMS reminders' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      '1 message sent — 1 simulated; 0 failed; 0 already sent.',
    );
    expect(sent).toBe(1);
  });

  it('does not retry a reminder send after a server failure that may have sent it', async () => {
    let attempts = 0;
    server.use(
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/sessions/:sessionId/sms-reminders', () => {
        attempts += 1;
        return HttpResponse.json(
          {
            error: { code: 'INTERNAL_ERROR', message: 'Reminder status was lost', requestId: 'r1' },
          },
          { status: 500 },
        );
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();
    const send = await screen.findByRole('button', { name: 'Send SMS reminders' });

    await user.click(send);
    await screen.findByRole('alert');
    await user.click(send);

    expect(attempts).toBe(1);
  });

  it('sends reminders and opens a household conversation without exposing a phone number', async () => {
    let sent = false;
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({
          sessionId: SESSION.id,
          unreadTotal: 1,
          households: [
            {
              referralId: PARCEL.referralId,
              reminderSentAt: null,
              messageCount: 1,
              unreadCount: 1,
            },
          ],
        }),
      ),
      http.post('/api/v1/sessions/:sessionId/sms-reminders', () => {
        sent = true;
        return HttpResponse.json({ reminded: 1, simulated: 1, failed: 0, alreadyReminded: 0 });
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
            {
              id: 'sms-before',
              referralId: PARCEL.referralId,
              kind: 'staff_reply',
              body: 'A recorded test reply',
              occurredAt: '2026-08-06T08:59:00.000Z',
              readAt: '2026-08-06T08:59:00.000Z',
              simulated: true,
            },
          ],
        }),
      ),
      http.post('/api/v1/referrals/:id/sms-messages', () =>
        HttpResponse.json(
          {
            id: 'sms-2',
            referralId: PARCEL.referralId,
            kind: 'staff_reply',
            body: 'We will keep your parcel for you.',
            occurredAt: '2026-08-06T09:01:00.000Z',
            readAt: '2026-08-06T09:01:00.000Z',
            simulated: true,
            phone: null,
          },
          { status: 201 },
        ),
      ),
      http.post('/api/v1/referrals/:id/sms-messages/read', () =>
        HttpResponse.json({ markedRead: 1 }),
      ),
    );
    // Text messages moved off the Clients tab onto its own route on
    // 2026-08-30 — `screenDetails.md`, "Session processing".
    renderApp(`/run-sessions/${SESSION.id}/messages`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Send SMS reminders' }));
    expect(await screen.findByText(/1 message sent — 1 simulated; 0 failed/)).toBeInTheDocument();
    expect(sent).toBe(true);
    await user.click(screen.getByText(/Sam Taylor: 1 message, 1 unread/));
    expect(await screen.findByText(/Running late/)).toBeInTheDocument();
    expect(screen.getByText('staff reply (simulated)')).toBeInTheDocument();
    expect(screen.queryByText(/\+44|phone/i)).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Reply by SMS' }), 'We will keep it.');
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText('Message simulated.')).toBeInTheDocument();
  });

  /**
   * Reconciliation only ever runs from the Clients tab, so the one reachable
   * way to land on Text messages with no pick list at all is a direct link to
   * it — a bookmark, a shared link, browser back/forward — on a session
   * nobody has opened yet. The session itself plainly exists (`GET /sessions`
   * answers fine), so the generic `404` notice, "That no longer exists",
   * would be actively wrong here; `RunSessionMessagesScreen` has its own
   * branch for exactly this `404` instead.
   */
  it('names the unprepared pick list rather than showing a generic 404 when Text messages is opened directly on a session nobody has opened yet', async () => {
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'No pick list', requestId: 'r1' } },
          { status: 404 },
        ),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}/messages`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Text messages' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/have not been prepared yet/)).toBeInTheDocument();
    const backLink = screen.getByRole('link', { name: 'Open the Clients tab' });
    expect(backLink).toHaveAttribute('href', `/run-sessions/${SESSION.id}`);
    // The session plainly exists, so neither the generic 404 headline nor any
    // other error notice may show alongside — or instead of — the sentence
    // above.
    expect(screen.queryByText('That no longer exists')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send SMS reminders' })).toBeNull();
  });

  it('is offered Client List and not the administrator maintenance links', async () => {
    server.use(http.get('/api/v1/sessions', () => HttpResponse.json({ sessions: [SESSION] })));

    renderApp('/run-sessions');

    expect(await screen.findByRole('heading', { name: 'Client List' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', {
        name: 'Client List',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sessions' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Referrals' })).toBeNull();
    const filters = screen.getByRole('region', { name: 'Session filters' });
    const results = await screen.findByRole('region', { name: 'Session results' });
    expect(within(filters).getByRole('group', { name: 'Date range' })).toBeInTheDocument();
    expect(await within(results).findByRole('link', { name: /6 Aug 2099/ })).toBeInTheDocument();
  });

  /**
   * The screen used to hide anything dated before today, which is exactly the
   * session with work left on it: outcomes and details are routinely completed
   * after the event. `screenDetails.md`, "#Session processing".
   */
  it('lists an open session in the past, and leaves out the completed and cancelled', async () => {
    // These used to be told apart by their locations. The list no longer names
    // one — the charity runs from a single hall — so they differ by the time
    // they start, which is what actually distinguishes two sessions on one day.
    const past = (id: string, status: Session['status'], startTime: string): Session => ({
      ...SESSION,
      id,
      status,
      startTime,
      sessionDate: '2020-01-04',
      startsAtUtc: '2020-01-04T10:00:00.000Z',
    });

    server.use(
      http.get('/api/v1/sessions', () =>
        HttpResponse.json({
          sessions: [
            past('past-planned', 'planned', '09:00'),
            past('past-in-progress', 'in_progress', '11:00'),
            past('past-confirmed', 'confirmed', '13:00'),
            past('past-cancelled', 'cancelled', '15:00'),
            SESSION,
          ],
        }),
      ),
    );

    renderApp('/run-sessions');

    // Both kinds of open session, however long ago they were.
    expect(await screen.findByText('09:00–10:30')).toBeInTheDocument();
    expect(screen.getByText('11:00–12:30')).toBeInTheDocument();
    // And the future one still, which is the behaviour that already worked.
    expect(screen.getByRole('link', { name: /6 Aug 2099/ })).toBeInTheDocument();

    // A confirmed session is signed off and a cancelled one is not being run,
    // so neither is on the list of what is left to do.
    expect(screen.queryByText('13:00–14:30')).toBeNull();
    expect(screen.queryByText('15:00–16:30')).toBeNull();
  });

  /**
   * Two sessions on one day is ordinary here, and the hours are in a column a
   * screen reader moving between links never visits. A list of identical
   * "Sat, 4 Jan 2020" links is a way to open the wrong session — on the screen
   * where attendance is recorded.
   */
  it('names each session link by its date and its hours, so two on one day are told apart', async () => {
    const sameDay = (id: string, startTime: string): Session => ({
      ...SESSION,
      id,
      startTime,
      sessionDate: '2020-01-04',
      startsAtUtc: '2020-01-04T10:00:00.000Z',
    });

    server.use(
      http.get('/api/v1/sessions', () =>
        HttpResponse.json({ sessions: [sameDay('morning', '09:00'), sameDay('midday', '11:00')] }),
      ),
    );

    renderApp('/run-sessions');

    expect(
      await screen.findByRole('link', { name: 'Sat, 4 Jan 2020, 09:00–10:30' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sat, 4 Jan 2020, 11:00–12:30' })).toBeInTheDocument();
    // The visible column layout is unchanged: only the date is drawn in the cell.
    expect(screen.getAllByText('Sat, 4 Jan 2020')).toHaveLength(2);
  });

  it('does not offer closed sessions, even when a stale URL asks for them', async () => {
    const past = (id: string, status: Session['status'], startTime: string): Session => ({
      ...SESSION,
      id,
      status,
      startTime,
      sessionDate: '2020-01-04',
      startsAtUtc: '2020-01-04T10:00:00.000Z',
    });

    server.use(
      http.get('/api/v1/sessions', () =>
        HttpResponse.json({
          sessions: [
            past('past-planned', 'planned', '09:00'),
            past('past-confirmed', 'confirmed', '13:00'),
            past('past-cancelled', 'cancelled', '15:00'),
          ],
        }),
      ),
    );

    renderApp('/run-sessions?completed=true');

    expect(await screen.findByText('09:00–10:30')).toBeInTheDocument();
    expect(screen.queryByText('13:00–14:30')).toBeNull();
    expect(screen.queryByText('15:00–16:30')).toBeNull();
    expect(screen.queryByLabelText('Show completed')).toBeNull();
  });

  it('does not load referrals or parcels when a closed session URL is hidden by the server', async () => {
    let referralsRequested = 0;
    server.use(
      http.get('/api/v1/sessions/:id', () =>
        HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'No such session', requestId: 'request-1' } },
          { status: 404 },
        ),
      ),
      http.get('/api/v1/referrals', () => {
        referralsRequested += 1;
        return HttpResponse.json({ referrals: [] });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    expect(await screen.findByRole('alert')).toHaveTextContent('That no longer exists');
    expect(screen.queryByText('Sam Taylor')).toBeNull();
    expect(referralsRequested).toBe(0);
  });

  it('does not describe an empty list as having no upcoming sessions', async () => {
    server.use(
      http.get('/api/v1/sessions', () =>
        HttpResponse.json({ sessions: [{ ...SESSION, status: 'confirmed' }] }),
      ),
    );

    renderApp('/run-sessions');

    // "No upcoming sessions" would be a claim about the future on a screen
    // that is no longer about the future.
    expect(await screen.findByText('No sessions to show')).toBeInTheDocument();
    expect(screen.queryByText(/upcoming/i)).toBeNull();
  });

  it('reconciles the selected session and opens the client pick-list workflow', async () => {
    let reconciled = false;
    let savedLines = 0;
    let generationBody: unknown;
    let markedReviewed = false;
    server.use(
      http.get('/api/v1/sessions/:id', ({ params }) => {
        expect(params.id).toBe(SESSION.id);
        return HttpResponse.json(SESSION);
      }),
      http.get('/api/v1/referrals', () =>
        HttpResponse.json({
          referrals: [
            {
              id: PARCEL.referralId,
              adults: PARCEL.adults,
              children: PARCEL.children,
              formId: FORM_ID,
              answers: {
                Allergies: 'Gluten-free food for one person',
                Pulses: 'Kidney beans please',
              },
            },
          ],
        }),
      ),
      http.post('/api/v1/sessions/:sessionId/pick-list', async ({ params, request }) => {
        reconciled = params.sessionId === SESSION.id;
        generationBody = await request.json();
        return HttpResponse.json({ ...PICK_LIST, parcelsCreated: 1, linesCreated: 1 });
      }),
      http.get('/api/v1/sessions/:sessionId/pick-list', ({ params }) => {
        expect(params.sessionId).toBe(SESSION.id);
        return HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [
            {
              ...PARCEL,
              picklistAdmin: 'Ring the bell twice',
              notes: 'No longer stocked: Marmite.',
            },
          ],
        });
      }),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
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
      http.put('/api/v1/parcels/:id/lines', async ({ request, params }) => {
        expect(params.id).toBe(PARCEL.id);
        expect(await request.json()).toEqual({ stockItemId: 'stock-1', quantity: 3 });
        savedLines += 1;
        return new HttpResponse(null, { status: 204 });
      }),
      http.post('/api/v1/parcels/:id/review', ({ params }) => {
        expect(params.id).toBe(PARCEL.id);
        expect(savedLines).toBe(1);
        markedReviewed = true;
        // The contract's answer: the patch writes `reviewedAt` into the cache.
        return HttpResponse.json({ id: PARCEL.id, reviewedAt: '2026-08-05T10:00:00.000Z' });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();

    // `RunSessionLayout` now renders the session's own date line as soon as
    // `GET /sessions/{id}` resolves — before the Clients tab's own effect has
    // fetched referrals and stock and posted the reconciliation — so the date
    // appearing is no longer proof that generation has happened. Wait on the
    // reconciliation itself instead.
    expect(await screen.findByText(/6 Aug 2099/)).toBeInTheDocument();
    await waitFor(() => {
      expect(reconciled).toBe(true);
    });
    // The marked answers are no longer sent: they are composed on every
    // showing. There are no preference lines here, but the server now
    // requires an entry per referral regardless — `lines: []` is what says
    // "checked, nothing needed" rather than "not checked yet".
    expect(generationBody).toEqual({ preferenceLines: [{ referralId: 'referral-1', lines: [] }] });
    /*
     * `aria-disabled`, and still in the tab order. A `disabled` button cannot be
     * focused, so the reason next to it never reaches anybody using a keyboard
     * or a screen reader — they meet a control that has silently become nothing.
     * Print all pick lists moved into the tab strip on 2026-08-30 —
     * `screenDetails.md`, "Session processing" — and there is no persistent
     * sentence to describe it from another tab, so its own `aria-label` carries
     * the reason instead of `aria-describedby`.
     */
    const print = screen.getByRole('button', {
      name: `Print all pick lists — unavailable. ${PRINT_UNAVAILABLE_REASON}`,
    });
    expect(print).toHaveAttribute('aria-disabled', 'true');
    expect(print).not.toBeDisabled();
    await user.click(screen.getByRole('link', { name: 'Check pick list' }));

    // The pick number and household name are the screen's own heading, and the
    // only place they appear — queried at level one because a second copy below
    // it is exactly what this asserts is gone.
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Pick #1: Sam Taylor' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Pick #1/)).toHaveLength(1);
    // The composition grid is the only account of the household here. The
    // adults/children pair is the grid's sizing axes — an adult is anyone over
    // 11 and the under-fives count towards neither — so it must not be read
    // back to a team lead as a description of who the bag is for.
    expect(screen.getByRole('table', { name: 'Household composition' })).toBeInTheDocument();
    expect(screen.queryByText(/Adults\/children/)).toBeNull();
    expect(screen.getByText('Baked beans')).toBeInTheDocument();
    expect(screen.getByText('Vegetarian')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as checked' })).toBeEnabled();
    // Composed afresh, read-only: the marked answers in form order, the admin
    // line, then the stored note. Nothing a team lead can type into.
    expect(
      within(screen.getByRole('region', { name: 'Information for pickers' })).getByText(
        (_, element) =>
          element?.tagName === 'P' &&
          element.textContent ===
            'Allergies: Gluten-free food for one person\nPulses: Vegetarian\nRing the bell twice\nNo longer stocked: Marmite.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Information for pickers' })).toBeNull();
    // Attendance and completion belong to the client list, and printing is a
    // whole-session action — none of the three may reach this screen. Matched
    // loosely on purpose: each attendance button is named for its household as
    // well as its outcome, and an exact-name query here would pass by failing to
    // match rather than by the button being absent.
    expect(screen.queryByRole('button', { name: /^Attended/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^No show/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Complete session' })).toBeNull();
    expect(screen.queryByText('Print all pick lists')).toBeNull();
    expect(screen.queryByText('Check every pick list before printing.')).toBeNull();

    const quantity = screen.getByRole('spinbutton', { name: /Baked beans/ });
    await user.click(quantity);
    await user.keyboard('{Control>}a{/Control}3');
    await user.click(screen.getByRole('button', { name: 'Mark as checked' }));
    await waitFor(() => {
      expect(savedLines).toBe(1);
      expect(markedReviewed).toBe(true);
    });
  });

  it('never lists a cancelled referral as a client for the session', async () => {
    const cancelledParcel: Parcel = {
      ...PARCEL,
      id: 'parcel-cancelled',
      referralId: 'referral-cancelled',
      pickNumber: 2,
      refereeFirstName: 'Cancelled',
      refereeSurname: 'Casey',
      attendance: 'cancelled',
    };
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL, cancelledParcel] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    expect(await screen.findByRole('cell', { name: 'Sam Taylor' })).toBeInTheDocument();
    expect(screen.queryAllByText(/Cancelled Casey/)).toHaveLength(0);
  });

  it('does not open a cancelled referral through a direct client link', async () => {
    const cancelledParcel: Parcel = { ...PARCEL, attendance: 'cancelled' };
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [cancelledParcel] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);

    expect(await screen.findByText('Client not found')).toBeInTheDocument();
  });

  it('initially offers selected and retired parcel lines in server shelf order', async () => {
    const apples = {
      id: 'stock-apples',
      name: 'Apples',
      category: 'Fresh food',
      description: null,
      shelfNumber: 'C1',
      lowStockThreshold: null,
      groupingId: null,
      unitsPerPack: null,
      packUnitLabel: null,
      isActive: true,
    };
    const beans = {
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
    };
    const oats = {
      id: 'stock-oats',
      name: 'Oats',
      category: 'Breakfast',
      description: null,
      shelfNumber: 'D2',
      lowStockThreshold: null,
      groupingId: null,
      unitsPerPack: null,
      packUnitLabel: null,
      isActive: false,
    };
    const parcelWithRetiredLine: Parcel = {
      ...PARCEL,
      lines: [
        ...PARCEL.lines,
        {
          stockItemId: oats.id,
          name: oats.name,
          description: oats.description,
          shelfNumber: oats.shelfNumber,
          quantity: 1,
        },
      ],
    };
    let stockOrder: string | null = null;
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [parcelWithRetiredLine] }),
      ),
      http.get('/api/v1/stock/items', ({ request }) => {
        stockOrder = new URL(request.url).searchParams.get('order');
        return HttpResponse.json({ items: [beans, apples, oats] });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);

    await screen.findByRole('heading', { level: 1, name: 'Pick #1: Sam Taylor' });

    const quantities = await screen.findAllByRole('spinbutton');
    expect(quantities).toHaveLength(2);
    expect(stockOrder).toBe('shelf');
    expect(quantities[0]).toHaveAccessibleName(/^Baked beans/);
    expect(quantities[0]).toHaveValue(2);
    expect(screen.queryByRole('spinbutton', { name: 'Apples' })).toBeNull();
    expect(quantities[1]).toHaveAccessibleName('Oats (retired)');
    expect(quantities[1]).toHaveValue(1);
  });

  it('shows the Information for pickers with no way to edit it, even while the session is open', async () => {
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, picklistAdmin: 'Ring the bell twice' }],
        }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);

    const information = await screen.findByRole('region', { name: 'Information for pickers' });
    expect(information).toHaveTextContent('Ring the bell twice');
    expect(information).toHaveTextContent('Allergies: Gluten-free food for one person');
    expect(screen.queryByRole('textbox', { name: 'Information for pickers' })).toBeNull();
    // The answer that is not marked for pickers stays in the preferences panel only.
    expect(information).not.toHaveTextContent('Household Components');
  });

  it('leaves the Information for pickers out when there is nothing to tell the picker', async () => {
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, answers: {}, picklistAdmin: null, notes: null }],
        }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Pick #1: Sam Taylor' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Information for pickers' })).toBeNull();
  });

  it('filters unselected stock items locally without hiding selected or retired parcel lines', async () => {
    const beans = {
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
    };
    const apples = {
      id: 'stock-apples',
      name: 'Apples',
      category: 'Fresh food',
      description: null,
      shelfNumber: 'C1',
      lowStockThreshold: null,
      groupingId: null,
      unitsPerPack: null,
      packUnitLabel: null,
      isActive: true,
    };
    const oats = {
      id: 'stock-oats',
      name: 'Oats',
      category: 'Breakfast',
      description: null,
      shelfNumber: 'D2',
      lowStockThreshold: null,
      groupingId: null,
      unitsPerPack: null,
      packUnitLabel: null,
      isActive: false,
    };
    const parcelWithRetiredLine: Parcel = {
      ...PARCEL,
      lines: [
        ...PARCEL.lines,
        {
          stockItemId: oats.id,
          name: oats.name,
          description: oats.description,
          shelfNumber: oats.shelfNumber,
          quantity: 1,
        },
      ],
    };
    let stockItemRequests = 0;
    let mutations = 0;
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [parcelWithRetiredLine] }),
      ),
      http.get('/api/v1/stock/items', () => {
        stockItemRequests += 1;
        return HttpResponse.json({ items: [oats, apples, beans] });
      }),
      http.put('/api/v1/parcels/:id/lines', () => {
        mutations += 1;
        return new HttpResponse(null, { status: 204 });
      }),
      http.post('/api/v1/parcels/:id/review', () => {
        mutations += 1;
        return HttpResponse.json({ id: PARCEL.id, reviewedAt: '2026-08-05T10:00:00.000Z' });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Pick #1: Sam Taylor' });

    // Not `getByRole`: the heading above depends only on the session and pick
    // list, but the panel's own content waits on the referral's own release —
    // one more async hop the heading's readiness says nothing about.
    const toggle = await screen.findByRole('checkbox', { name: 'Show unselected Stock items' });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole('spinbutton', { name: 'Apples' })).toBeNull();
    expect(await screen.findByRole('spinbutton', { name: /Baked beans/ })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Oats (retired)' })).toBeInTheDocument();

    const stockItemRequestsBeforeToggle = stockItemRequests;
    const mutationsBeforeToggle = mutations;
    await user.click(toggle);

    expect(toggle).toBeChecked();
    expect(await screen.findByRole('spinbutton', { name: 'Apples' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: /Baked beans/ })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Oats (retired)' })).toBeInTheDocument();
    expect(stockItemRequests).toBe(stockItemRequestsBeforeToggle);
    expect(mutations).toBe(mutationsBeforeToggle);

    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole('spinbutton', { name: 'Apples' })).toBeNull();
    expect(stockItemRequests).toBe(stockItemRequestsBeforeToggle);
    expect(mutations).toBe(mutationsBeforeToggle);
  });

  it('loads the pick list when a client workspace is opened directly', async () => {
    let loadedPickList = false;
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.get('/api/v1/sessions/:sessionId/pick-list', ({ params }) => {
        loadedPickList = params.sessionId === SESSION.id;
        return HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] });
      }),
      http.get('/api/v1/stock/items', () => HttpResponse.json({ items: [] })),
    );

    renderApp(`/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Pick #1: Sam Taylor' }),
    ).toBeInTheDocument();
    expect(loadedPickList).toBe(true);
  });

  it('never carries one household’s unsaved pick list onto another', async () => {
    /*
     * The workspace seeds its draft quantities from the parcel once, when it
     * mounts. This route is `clients/:parcelId`, so React reuses the component
     * across a change of household unless it is keyed — and the second household
     * would then be shown, and saved, holding the first one's pick list. Nothing
     * links between two clients today; this is what stops that link being
     * dangerous to add.
     */
    const secondParcel: Parcel = {
      ...PARCEL,
      id: 'parcel-2',
      referralId: 'referral-2',
      pickNumber: 2,
      refereeFirstName: 'Jo',
      refereeSurname: 'Patel',
      lines: [
        {
          ...(PARCEL.lines[0] ?? { name: '', description: null, shelfNumber: '' }),
          stockItemId: 'stock-1',
          quantity: 5,
        },
      ],
    };
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL, secondParcel] }),
      ),
    );

    const { router } = renderApp(`/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);
    const user = userEvent.setup();

    const quantity = await screen.findByRole('spinbutton', { name: /Baked beans/ });
    expect(quantity).toHaveValue(2);
    await user.click(quantity);
    await user.keyboard('{Control>}a{/Control}9');
    expect(quantity).toHaveValue(9);

    await act(async () => {
      await router.navigate(`/run-sessions/${SESSION.id}/clients/${secondParcel.id}`);
    });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Pick #2: Jo Patel' }),
    ).toBeInTheDocument();
    // Jo Patel's own five tins, not Sam Taylor's abandoned nine. Not
    // `getByRole`: the heading says nothing about whether the panel's own
    // release fetch, for the newly navigated-to parcel, has resolved yet.
    expect(await screen.findByRole('spinbutton', { name: /Baked beans/ })).toHaveValue(5);
  });

  it('lets a team lead leave a pick list without saving, and does not save when they do', async () => {
    /*
     * `screenDetails.md` asks that leaving with unsaved changes "asks whether to
     * save first". Offering only Save and Cancel cannot take no for an answer:
     * somebody who has typed a quantity onto the wrong household would have no
     * way off the screen except to save it.
     */
    let saves = 0;
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.put('/api/v1/parcels/:id/lines', () => {
        saves += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);
    const user = userEvent.setup();

    const quantity = await screen.findByRole('spinbutton', { name: /Baked beans/ });
    await user.click(quantity);
    await user.keyboard('{Control>}a{/Control}7');

    await user.click(screen.getByRole('link', { name: 'Back to clients' }));
    expect(await screen.findByRole('heading', { name: 'Save pick list changes?' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Discard changes' }));

    expect(await screen.findByRole('heading', { name: 'Clients' })).toBeInTheDocument();
    expect(saves).toBe(0);
  });

  it('allows a reviewed household outcome to change while its session remains open', async () => {
    let attendance = 'attended';
    let requestedOutcome: string | undefined;
    const reviewedParcel: Parcel = {
      ...PARCEL,
      attendance: 'attended',
      reviewedAt: '2026-08-05T10:00:00.000Z',
    };
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...reviewedParcel, attendance }],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.get('/api/v1/stock/items', () => HttpResponse.json({ items: [] })),
      http.post('/api/v1/parcels/:id/attendance', async ({ request, params }) => {
        expect(params.id).toBe(PARCEL.id);
        const body = await request.json();
        if (typeof body === 'object' && body !== null && 'attendance' in body) {
          requestedOutcome = String(body.attendance);
          attendance = requestedOutcome;
        }
        return HttpResponse.json({
          id: PARCEL.id,
          attendance,
          stockMoved: false,
          alreadyRecorded: false,
        });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();

    // The household is part of the name, so one session's worth of rows does not
    // present a screen reader with twenty identical pairs of buttons.
    expect(
      await screen.findByRole('button', { name: 'Attended — pick #1, Sam Taylor' }),
    ).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'No show — pick #1, Sam Taylor' }));

    await waitFor(() => {
      expect(requestedOutcome).toBe('no_show');
    });
    expect(screen.queryByText(/cannot be undone/i)).toBeNull();
  });

  /**
   * Reviewing settles the quantities; it does not close the list. The lines
   * stay editable right up to the session being confirmed — which is the whole
   * of what a picker finding an empty shelf, or a stock check answering that an
   * item is short, then does something about. Losing the way back into the
   * household is losing that.
   */
  it('keeps a way back into a reviewed pick list, and stops offering it once stock has moved', async () => {
    let attendance = 'pending';
    const reviewedParcel: Parcel = { ...PARCEL, reviewedAt: '2026-08-05T10:00:00.000Z' };
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [{ ...reviewedParcel, attendance }] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/parcels/:id/attendance', () => {
        attendance = 'attended';
        return HttpResponse.json({
          id: PARCEL.id,
          attendance,
          stockMoved: true,
          alreadyRecorded: false,
        });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();

    // Named for the household, like the outcome buttons it stands beside.
    const amend = await screen.findByRole('link', {
      name: 'Amend Pick list — pick #1, Sam Taylor',
    });
    expect(amend).toHaveAttribute('href', `/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);

    // …and it really does open the editable workspace, rather than a link that
    // reaches a screen with every quantity locked.
    await user.click(amend);
    await screen.findByRole('heading', { level: 1, name: 'Pick #1: Sam Taylor' });
    expect(await screen.findByRole('spinbutton', { name: /Baked beans/ })).toBeEnabled();

    await user.click(screen.getByRole('link', { name: 'Back to clients' }));

    // An outcome is what stops the parcel changing, because by then its stock
    // has left the shelves. The link stays — the contents are still worth
    // reading — but it no longer promises an amendment it cannot deliver.
    await user.click(await screen.findByRole('button', { name: 'Attended — pick #1, Sam Taylor' }));
    expect(
      await screen.findByRole('link', { name: 'View Pick list — pick #1, Sam Taylor' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Amend Pick list/ })).toBeNull();
  });

  it('names the pick numbers still waiting when the session refuses to close', async () => {
    /*
     * `screenDetails.md`: "When the screen refuses to close a session it names
     * the pick numbers still waiting, because what the team leader needs to know
     * is who is missing."
     *
     * Reaching it takes a race, which is the point. The button is disabled until
     * every parcel on screen has an outcome, so a `409` means somebody else
     * added a household — a late referral reconciled in — between this screen
     * loading and the tap. That is the end of a session, in a hall, with
     * somebody waiting to go home, and until now the button simply did nothing.
     */
    const attendedParcel: Parcel = {
      ...PARCEL,
      reviewedAt: '2026-08-05T10:00:00.000Z',
      attendance: 'attended',
    };
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [attendedParcel] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/sessions/:sessionId/confirm', () =>
        HttpResponse.json(
          {
            error: {
              code: 'CONFLICT',
              message: 'Every household must be marked before the session can be completed.',
              requestId: 'req-confirm',
              details: { pendingPickNumbers: [4, 11] },
            },
          },
          { status: 409 },
        ),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Complete session' }));

    const refusal = await screen.findByRole('alert');
    expect(refusal).toHaveTextContent(
      'Every household must be marked before the session can be completed.',
    );
    // The numbers themselves, because "someone is missing" is not actionable.
    expect(refusal).toHaveTextContent('4');
    expect(refusal).toHaveTextContent('11');
  });

  it('names the clients still without a pick list when the session refuses to close that way', async () => {
    /*
     * The server now defers creating a parcel for a referral it has not been
     * given preferences for, rather than creating one without them — see
     * `release-pick-list.logic.ts`. `POST /sessions/{id}/confirm` can refuse
     * for that reason too, distinct from `pendingPickNumbers`: a household
     * holds a place but was never given a parcel at all. This is reachable by
     * the same kind of race as the pick-number refusal above — the button is
     * clickable because every parcel this screen loaded has an outcome, but a
     * referral reconciled in elsewhere between load and the tap has no parcel
     * yet by the time the server checks.
     */
    const attendedParcel: Parcel = {
      ...PARCEL,
      reviewedAt: '2026-08-05T10:00:00.000Z',
      attendance: 'attended',
    };
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [attendedParcel] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/sessions/:sessionId/confirm', () =>
        HttpResponse.json(
          {
            error: {
              code: 'CONFLICT',
              message: 'Every household must be marked before the session can be completed.',
              requestId: 'req-confirm',
              details: { missingParcels: ['referral-2'] },
            },
          },
          { status: 409 },
        ),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Complete session' }));

    const refusal = await screen.findByRole('alert');
    expect(refusal).toHaveTextContent(
      'Every household must be marked before the session can be completed.',
    );
    expect(refusal).toHaveTextContent('1 client still does not have a pick list');
  });

  it('does not fetch, mark or open print sheets through a copied print URL before review', async () => {
    let printFetched = false;
    let markedPrinted = false;
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] }),
      ),
      http.get('/api/v1/pick-lists/:id/print', () => {
        printFetched = true;
        return HttpResponse.json({ pickList: PICK_LIST, parcels: [] });
      }),
      http.post('/api/v1/pick-lists/:id/print', () => {
        markedPrinted = true;
        return HttpResponse.json(PICK_LIST);
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}/print`);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Check every pick list before printing.',
    );
    expect(printFetched).toBe(false);
    expect(markedPrinted).toBe(false);
    expect(printSpy).not.toHaveBeenCalled();
    printSpy.mockRestore();
  });

  it("shows a client's name as plain text, with no way through to their referral", async () => {
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    // The name is there — this must fail because the link is absent, not
    // because the row never rendered.
    expect(await screen.findByRole('cell', { name: 'Sam Taylor' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sam Taylor' })).toBeNull();
    // Amending and cancelling a referral are administrator work, so nothing on
    // this screen points a team lead at that screen for any household.
    expect(
      screen.queryByRole('link', { name: new RegExp(`referrals/${PARCEL.referralId}`) }),
    ).toBeNull();
  });

  it('says a session has nobody on it rather than drawing column headings with nothing under them', async () => {
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    expect(await screen.findByText('No clients on this session.')).toBeInTheDocument();
    // A header-only table reads as a list that failed to load, so there must
    // be no table at all rather than an empty one.
    expect(screen.queryByRole('table', { name: 'Clients on this session' })).toBeNull();
  });

  it('shows compact First? and Voucher columns when the session is in the voucher date range', async () => {
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, firstTimeMarker: 'admin', voucherInstruction: 'provide_voucher' }],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    // The table's own name for anyone who cannot see the `Clients` heading
    // above it — a caption rather than a second, visible title.
    expect(
      await screen.findByRole('table', { name: 'Clients on this session' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Pick #' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Client' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'First?' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Voucher' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Status' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Action' })).toBeInTheDocument();

    // The pick number is the row header — what matches a sheet in a hall to
    // this row — and the rest of the row is read off it: the household, the
    // outcome so far, and the one thing there is to do about it.
    expect(screen.getByRole('rowheader', { name: '#1' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Sam Taylor' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Admin' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Voucher' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'To check' })).toBeInTheDocument();
    expect(
      screen.getByRole('cell', { name: 'Check pick list' }).querySelector('a'),
    ).toHaveAttribute('href', `/run-sessions/${SESSION.id}/clients/${PARCEL.id}`);
  });

  it('shows Admin in the Client List voucher cell while an administrator decision is outstanding', async () => {
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, firstTimeMarker: 'admin', voucherInstruction: 'refer_to_admin' }],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    await screen.findByRole('table', { name: 'Clients on this session' });
    const row = screen.getByRole('rowheader', { name: '#1' }).parentElement;
    if (row === null) throw new Error('Client row is absent');
    const voucherCell = within(row).getAllByRole('cell').at(2);
    if (voucherCell === undefined) throw new Error('Voucher cell is absent');
    expect(voucherCell).toHaveTextContent('Admin');
  });

  /**
   * `screenDetails.md`, "#Session processing": the referrer's own words, in a
   * narrow column squeezed in immediately before the status.
   */
  it('shows pick-list notes in their own column immediately before the status', async () => {
    server.use(
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [
            { ...PARCEL, picklistAdmin: 'Bring to side door' },
            { ...PARCEL, id: 'parcel-2', referralId: 'referral-2', pickNumber: 2 },
          ],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    const table = await screen.findByRole('table', { name: 'Clients on this session' });
    const headings = within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(headings).not.toContain('Pick list notes');
    expect(
      within(table).getByRole('cell', {
        name: 'Pick list notes for pick #1, Sam Taylor: Bring to side door',
      }),
    ).toBeInTheDocument();
  });

  it('adds no tab stop for pick-list notes that fit their two lines', async () => {
    // jsdom lays nothing out, so stand in for an answer that exactly fits.
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(60);
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
    onTestFinished(() => {
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    });
    server.use(
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, picklistAdmin: 'A short note' }],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    const answer = await screen.findByText('A short note');
    expect(answer).not.toHaveAttribute('tabindex');
    expect(screen.queryByRole('group', { name: /^Pick list notes/ })).toBeNull();
  });

  it('lets the keyboard reach pick-list notes too long for their two lines', async () => {
    // jsdom lays nothing out, so stand in for an answer that overflows its cell.
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockReturnValue(120);
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
    onTestFinished(() => {
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    });
    server.use(
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, picklistAdmin: 'A long note' }],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    const answer = await screen.findByRole('group', {
      name: 'Pick list notes for pick #1, Sam Taylor, scrolls',
    });
    expect(answer).toHaveTextContent('A long note');
    expect(answer).toHaveAttribute('tabindex', '0');
  });

  it('does not show a Voucher column outside the active voucher date range', async () => {
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, firstTimeMarker: 'admin', voucherInstruction: null }],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    expect(await screen.findByRole('columnheader', { name: 'First?' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Voucher' })).toBeNull();
  });

  it('marks Complete session aria-disabled, not disabled, while a client still lacks an outcome, and does not submit when clicked', async () => {
    let confirmCalled = false;
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [PARCEL] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/sessions/:sessionId/confirm', () => {
        confirmCalled = true;
        return HttpResponse.json({ ...SESSION, status: 'confirmed' });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();

    // Still findable by role and still in the tab order — a `disabled`
    // button leaves the accessible tree entirely, which is exactly what a
    // keyboard or screen-reader user must not meet here.
    const complete = await screen.findByRole('button', { name: 'Complete session' });
    expect(complete).toHaveAttribute('aria-disabled', 'true');
    expect(complete).not.toBeDisabled();
    expect(complete).toHaveAccessibleDescription(
      'Record an outcome for every client before completing session.',
    );

    await user.click(complete);

    expect(confirmCalled).toBe(false);
  });

  it('marks Complete session aria-disabled while a client holding a place has no pick list at all', async () => {
    /*
     * The server now defers creating a parcel for a referral it has not been
     * given preferences for yet (`referralsAwaitingPreferences` on generate/
     * reconcile), rather than creating one without them. `allOutcomesRecorded`
     * used to be `allParcelsReviewed`, which cannot see this case at all —
     * the referral is simply absent from `parcels`, so every known parcel
     * being reviewed does not mean every client has one.
     */
    let confirmCalled = false;
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.get('/api/v1/referrals', () =>
        HttpResponse.json({ referrals: [{ id: 'referral-2', status: 'active' }] }),
      ),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/sessions/:sessionId/confirm', () => {
        confirmCalled = true;
        return HttpResponse.json({ ...SESSION, status: 'confirmed' });
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}`);
    const user = userEvent.setup();

    expect(
      await screen.findByText('1 client on this session does not have a pick list yet', {
        exact: false,
      }),
    ).toBeInTheDocument();

    const complete = screen.getByRole('button', { name: 'Complete session' });
    expect(complete).toHaveAttribute('aria-disabled', 'true');
    expect(complete).not.toBeDisabled();
    expect(complete).toHaveAccessibleDescription(
      'One or more clients do not have a pick list yet — reopen this tab to try again.',
    );

    await user.click(complete);

    expect(confirmCalled).toBe(false);
  });

  it('enables Complete session as a live button once every client has an outcome', async () => {
    const attendedParcel: Parcel = {
      ...PARCEL,
      reviewedAt: '2026-08-05T10:00:00.000Z',
      attendance: 'attended',
    };
    server.use(
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [attendedParcel] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}`);

    const complete = await screen.findByRole('button', { name: 'Complete session' });
    expect(complete).toBeEnabled();
    // Live: `aria-disabled="false"` while the request is not in flight, which
    // is what the button carries the rest of the time. Asserted as the value
    // rather than the attribute's absence, because the in-flight state is the
    // same attribute reading `true` — an absence assertion would pass if the
    // wiring were dropped altogether.
    expect(complete).toHaveAttribute('aria-disabled', 'false');
    expect(
      screen.queryByText('Record an outcome for every client before completing session.'),
    ).toBeNull();
  });

  it('removes completed-session and referral cache entries before returning a team lead to the list', async () => {
    const attendedParcel: Parcel = {
      ...PARCEL,
      reviewedAt: '2026-08-05T10:00:00.000Z',
      attendance: 'attended',
    };
    let closed = false;
    server.use(
      http.get('/api/v1/sessions', () => HttpResponse.json({ sessions: closed ? [] : [SESSION] })),
      http.get('/api/v1/sessions/:id', () => HttpResponse.json(SESSION)),
      http.post('/api/v1/sessions/:sessionId/pick-list', () => HttpResponse.json(PICK_LIST)),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [attendedParcel] }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/sessions/:sessionId/confirm', () => {
        closed = true;
        return HttpResponse.json({ ...SESSION, status: 'confirmed' });
      }),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { retry: false } },
    });
    // A referral opened earlier in the session must not survive closure in the
    // in-memory cache, even though this role cannot navigate to it from here.
    queryClient.setQueryData(referralKeys.detail(PARCEL.referralId), {
      referralId: PARCEL.referralId,
    });
    const { router } = renderApp('/run-sessions', queryClient);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('link', { name: /Thu, 6 Aug 2099, 10:00–11:30/ }));
    await user.click(await screen.findByRole('button', { name: 'Complete session' }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/run-sessions');
    });
    expect(await screen.findByText('No sessions to show')).toBeInTheDocument();
    expect(screen.queryByText('Sam Taylor')).toBeNull();
    await waitFor(() => {
      expect(queryClient.getQueriesData({ queryKey: referralKeys.all })).toEqual([]);
      expect(queryClient.getQueriesData({ queryKey: sessionKeys.all })).toEqual([
        [expect.any(Array), []],
      ]);
    });
  });

  it('prints the Information for pickers composed from the session parcel: marked answers, admin line, stored note', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    onTestFinished(() => {
      printSpy.mockRestore();
    });
    const reviewedParcel: Parcel = {
      ...PARCEL,
      reviewedAt: '2026-08-05T10:00:00.000Z',
      picklistAdmin: 'Ring the bell twice',
      notes: 'No longer stocked: Marmite.',
    };
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [reviewedParcel] }),
      ),
      http.get('/api/v1/pick-lists/:id/print', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [
            {
              pickNumber: 1,
              refereeFirstName: 'Sam',
              refereeSurname: 'Taylor',
              isDelivery: false,
              deliveryAddress: null,
              deliveryPostcode: null,
              deliveryPhone: null,
              notes: 'No longer stocked: Marmite.',
              lines: [],
            },
          ],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/pick-lists/:id/print', () => HttpResponse.json(PICK_LIST)),
    );

    renderApp(`/run-sessions/${SESSION.id}/print`);

    const information = await screen.findByRole('region', { name: 'Information for pickers' });
    expect(
      within(information).getByText(
        (_, element) =>
          element?.tagName === 'P' &&
          element.textContent ===
            'Allergies: Gluten-free food for one person\nPulses: Vegetarian\nRing the bell twice\nNo longer stocked: Marmite.',
      ),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(printSpy).toHaveBeenCalledOnce();
    });
  });

  it.each([
    {
      description: 'the former 0-4 and 5-11 age bands',
      answers: {
        'Household Components': { '0-4': { female: 1 }, '5-11': { male: 2 } },
      },
      expectedAgeBandLabels: ['0–4', '5–11'],
    },
    {
      description: 'the former Household composition answer key',
      answers: {
        'Household composition': { '0-4': { female: 1 }, '5-11': { male: 2 } },
      },
      expectedAgeBandLabels: ['0–4', '5–11'],
    },
    {
      description: 'a former answer key containing only shared age bands',
      answers: {
        'Household composition': { '12-17': { female: 1 } },
      },
      expectedAgeBandLabels: ['0–4', '5–11'],
    },
    {
      description: 'the human-readable labels from an historic released form',
      answers: {
        'Household Components': {
          '0-2': { Female: 1 },
          '18 to State Pension age': { Male: 1 },
        },
      },
      expectedAgeBandLabels: ['0–2', '3–11'],
    },
  ])(
    'prints household composition from $description',
    async ({ answers, expectedAgeBandLabels }) => {
      const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
      onTestFinished(() => {
        printSpy.mockRestore();
      });
      const reviewedParcel: Parcel = {
        ...PARCEL,
        reviewedAt: '2026-10-16T13:30:00.000Z',
        answers,
      };
      server.use(
        http.get('/api/v1/sessions/:sessionId/pick-list', () =>
          HttpResponse.json({ pickList: PICK_LIST, parcels: [reviewedParcel] }),
        ),
        http.get('/api/v1/pick-lists/:id/print', () =>
          HttpResponse.json({
            pickList: PICK_LIST,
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
          }),
        ),
        http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
          HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
        ),
        http.post('/api/v1/pick-lists/:id/print', () => HttpResponse.json(PICK_LIST)),
      );

      renderApp(`/run-sessions/${SESSION.id}/print`);

      const composition = await screen.findByRole('table', { name: 'Household composition' });
      for (const label of expectedAgeBandLabels) {
        expect(within(composition).getByRole('columnheader', { name: label })).toBeInTheDocument();
      }
      const instructions = screen.getByRole('region', { name: 'Team lead instructions' });
      expect(instructions).toBeEmptyDOMElement();
      expect(screen.getByRole('heading', { name: '#1 Sam Taylor' })).toBeInTheDocument();
      // The instructions are the first header/grid item, under the identity;
      // print CSS puts that first item in the first third and bottom-aligns it
      // with this composition grid.
      expect(instructions.closest('header')).toContainElement(composition);
      expect(
        instructions.compareDocumentPosition(composition) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      await waitFor(() => {
        expect(printSpy).toHaveBeenCalledOnce();
      });
    },
  );

  it('reprints with pick list admin notes changed since the sheets were first printed', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    onTestFinished(() => {
      printSpy.mockRestore();
    });
    let picklistAdmin = 'Ring the bell twice';
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, reviewedAt: '2026-08-05T10:00:00.000Z', picklistAdmin }],
        }),
      ),
      http.get('/api/v1/pick-lists/:id/print', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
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
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/pick-lists/:id/print', () => HttpResponse.json(PICK_LIST)),
    );

    renderApp(`/run-sessions/${SESSION.id}/print`);
    await waitFor(() => {
      expect(printSpy).toHaveBeenCalledOnce();
    });
    expect(screen.getByRole('region', { name: 'Information for pickers' })).toHaveTextContent(
      'Ring the bell twice',
    );

    // An administrator changes the line from another device.
    picklistAdmin = 'Leave at the side door';
    let textAtSecondPrint = '';
    printSpy.mockImplementation(() => {
      textAtSecondPrint = screen.getByRole('region', {
        name: 'Information for pickers',
      }).textContent;
    });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open print dialog' }));
    await waitFor(() => {
      expect(printSpy).toHaveBeenCalledTimes(2);
    });
    expect(textAtSecondPrint).toContain('Leave at the side door');
  });

  it('holds the sheets back when a household’s referral form cannot be loaded', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    onTestFinished(() => {
      printSpy.mockRestore();
    });
    server.use(
      http.get(RELEASES_BULK, () => HttpResponse.json({ releases: [] })),
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, reviewedAt: '2026-08-05T10:00:00.000Z' }],
        }),
      ),
      http.get('/api/v1/pick-lists/:id/print', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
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
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}/print`);

    expect(await screen.findByRole('alert')).toHaveTextContent(/sheets are held back/);
    expect(printSpy).not.toHaveBeenCalled();
  });

  it('prints a labelled blank back for a parcel that fits on the front', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    onTestFinished(() => {
      printSpy.mockRestore();
    });
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, reviewedAt: '2026-08-05T10:00:00.000Z' }],
        }),
      ),
      http.get('/api/v1/pick-lists/:id/print', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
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
              lines: PARCEL.lines,
            },
          ],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/pick-lists/:id/print', () => HttpResponse.json(PICK_LIST)),
    );

    renderApp(`/run-sessions/${SESSION.id}/print`);

    await screen.findByRole('button', { name: 'Open print dialog' });
    await waitFor(() => {
      expect(printSpy).toHaveBeenCalledOnce();
    });
    expect(screen.getByText('Printed page 1 of 2')).toBeInTheDocument();
    expect(screen.getByText('Printed page 2 of 2')).toBeInTheDocument();
    expect(screen.getByText('Pick #1 — Sam Taylor — page 2 of 2')).toBeInTheDocument();
    expect(
      screen.queryByRole('table', { name: 'Picking items, page 2, column 1' }),
    ).not.toBeInTheDocument();
  });

  it('uses the back for stock when Information for pickers fills the front', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    onTestFinished(() => {
      printSpy.mockRestore();
    });
    const informationOnlyParcel: Parcel = {
      ...PARCEL,
      reviewedAt: '2026-08-05T10:00:00.000Z',
      picklistAdmin: Array.from({ length: 21 }, () => 'x').join('\n'),
      answers: { 'Household Components': PARCEL.answers['Household Components'] },
    };
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [informationOnlyParcel] }),
      ),
      http.get('/api/v1/pick-lists/:id/print', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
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
              lines: PARCEL.lines,
            },
          ],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/pick-lists/:id/print', () => HttpResponse.json(PICK_LIST)),
    );

    renderApp(`/run-sessions/${SESSION.id}/print`);

    await screen.findByRole('button', { name: 'Open print dialog' });
    await waitFor(() => {
      expect(printSpy).toHaveBeenCalledOnce();
    });
    expect(
      screen.queryByRole('table', { name: 'Picking items, page 1, column 1' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('table', { name: 'Picking items, page 2, column 1' }),
    ).toHaveTextContent('Baked beans');
    expect(screen.getByText('Pick #1 — Sam Taylor — page 2 of 2')).toBeInTheDocument();
  });

  it('holds a parcel back only when it would need a fifth printed page', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    onTestFinished(() => {
      printSpy.mockRestore();
    });
    const lines = Array.from({ length: 211 }, (_, index) => ({
      stockItemId: `stock-${String(index + 1)}`,
      name: `Stock item ${String(index + 1)}`,
      description: null,
      shelfNumber: `A${String(index + 1)}`,
      quantity: 1,
    }));
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [{ ...PARCEL, reviewedAt: '2026-08-05T10:00:00.000Z' }],
        }),
      ),
      http.get('/api/v1/pick-lists/:id/print', () =>
        HttpResponse.json({
          pickList: PICK_LIST,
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
              lines,
            },
          ],
        }),
      ),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
    );

    renderApp(`/run-sessions/${SESSION.id}/print`);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Pick #1 cannot fit on two double-sided sheets',
    );
    expect(printSpy).not.toHaveBeenCalled();
  });

  it('prints only after every parcel has been reviewed', async () => {
    let markedPrinted = false;
    let printReads = 0;
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const reviewedParcel: Parcel = {
      ...PARCEL,
      reviewedAt: '2026-08-05T10:00:00.000Z',
      // One line of Information for pickers, which the page calibration below
      // depends on: Pulses is left out so only Allergies is composed.
      answers: {
        Allergies: PARCEL.answers.Allergies,
        'Household Components': PARCEL.answers['Household Components'],
        'Reason for referral': 'Never print this either',
      },
    };
    server.use(
      http.get('/api/v1/sessions/:sessionId/pick-list', () =>
        HttpResponse.json({ pickList: PICK_LIST, parcels: [reviewedParcel] }),
      ),
      http.get('/api/v1/pick-lists/:id/print', () => {
        printReads += 1;
        return HttpResponse.json({
          pickList: PICK_LIST,
          parcels: [
            {
              pickNumber: 1,
              refereeFirstName: 'Sam',
              refereeSurname: 'Taylor',
              isDelivery: false,
              deliveryAddress: null,
              deliveryPostcode: null,
              deliveryPhone: null,
              // Composed from the session parcel, never read from here.
              notes: 'Stale printed text that must not appear',
              reason: 'Never print this',
              lines: [
                {
                  stockItemId: 'a1',
                  name: 'Apples',
                  description: null,
                  shelfNumber: 'A1',
                  quantity: 1,
                },
                {
                  stockItemId: 'a2',
                  name: 'Baked beans',
                  description: 'In tomato sauce',
                  shelfNumber: 'A2',
                  quantity: 2,
                },
                {
                  stockItemId: 'a10',
                  name: 'Cereal',
                  description: null,
                  shelfNumber: 'A10',
                  quantity: 3,
                },
                {
                  stockItemId: 'b1',
                  name: 'Dried pasta',
                  description: null,
                  shelfNumber: 'B1',
                  quantity: 4,
                },
                {
                  stockItemId: 'b2',
                  name: 'Eggs',
                  description: null,
                  shelfNumber: 'B2',
                  quantity: 5,
                },
                {
                  stockItemId: 'c1',
                  name: 'Flour',
                  description: null,
                  shelfNumber: 'C1',
                  quantity: 6,
                },
                {
                  stockItemId: 'c2',
                  name: 'Jam',
                  description: null,
                  shelfNumber: 'C2',
                  quantity: 7,
                },
                ...Array.from({ length: 95 }, (_, index) => ({
                  stockItemId: `extra-${String(index + 8)}`,
                  name: `Extra item ${String(index + 8)}`,
                  description: null,
                  shelfNumber: `Z${String(index + 8)}`,
                  quantity: 1,
                })),
              ],
            },
          ],
        });
      }),
      http.get('/api/v1/sessions/:sessionId/sms-summary', () =>
        HttpResponse.json({ sessionId: SESSION.id, unreadTotal: 0, households: [] }),
      ),
      http.post('/api/v1/pick-lists/:id/print', () => {
        markedPrinted = true;
        return HttpResponse.json(PICK_LIST);
      }),
    );

    renderApp(`/run-sessions/${SESSION.id}/print`);

    const openPrint = await screen.findByRole('button', { name: 'Open print dialog' });
    expect(openPrint).toBeInTheDocument();
    await waitFor(() => {
      expect(markedPrinted).toBe(true);
      expect(printSpy).toHaveBeenCalledOnce();
    });
    const readsBeforeManualPrint = printReads;
    await userEvent.setup().click(openPrint);
    await waitFor(() => {
      expect(printReads).toBeGreaterThan(readsBeforeManualPrint);
      expect(printSpy).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByText(/voucher/i)).toBeNull();
    expect(screen.getByRole('table', { name: 'Household composition' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Information for pickers' })).toHaveTextContent(
      'Allergies: Gluten-free food for one person',
    );
    for (const column of [1, 2, 3]) {
      expect(
        screen.getByRole('table', { name: `Picking items, page 1, column ${String(column)}` }),
      ).toBeInTheDocument();
    }
    const firstColumnItems = within(
      screen.getByRole('table', { name: 'Picking items, page 1, column 1' }),
    )
      .getAllByRole('rowheader')
      .map((cell) => cell.textContent);
    expect(firstColumnItems.slice(0, 7)).toEqual([
      'Apples',
      'Baked beansIn tomato sauce',
      'Cereal',
      'Dried pasta',
      'Eggs',
      'Flour',
      'Jam',
    ]);
    expect(firstColumnItems).toHaveLength(11);
    expect(screen.getByText('Printed page 1 of 4')).toBeInTheDocument();
    expect(screen.getByText('Printed page 2 of 4')).toBeInTheDocument();
    expect(screen.getByText('Printed page 3 of 4')).toBeInTheDocument();
    expect(screen.getByText('Printed page 4 of 4')).toBeInTheDocument();
    expect(screen.getByText('Pick #1 — Sam Taylor — page 2 of 4')).toBeInTheDocument();
    expect(screen.getByText('Pick #1 — Sam Taylor — page 3 of 4')).toBeInTheDocument();
    expect(screen.getByText('Pick #1 — Sam Taylor — page 4 of 4')).toBeInTheDocument();
    expect(
      screen.queryByRole('table', { name: 'Picking items, page 4, column 1' }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('table', { name: 'Picking items, page 2, column 1' })).getByRole(
        'rowheader',
        { name: 'Extra item 45' },
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('table', { name: 'Picking items, page 1, column 1' })).getByRole(
        'cell',
        {
          name: '2',
        },
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Allergies' })).toBeNull();
    expect(screen.queryByText('Never print this')).toBeNull();
    expect(screen.queryByText('Never print this either')).toBeNull();
    expect(screen.queryByText(/Stale printed text/)).toBeNull();
    printSpy.mockRestore();
  });
});
