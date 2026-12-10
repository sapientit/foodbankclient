import { hashKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { useCallback } from 'react';
import { api } from '../../api/client';
import type { components, paths } from '../../api/schema';
import { unwrap, unwrapVoid } from '../../api/unwrap';
import { fetchConfigurationReleasesBulk } from '../configuration-releases/queries';
import { referralKeys } from '../referrals/keys';
import type { Referral } from '../referrals/queries';
import { sessionKeys } from '../sessions/keys';
import { pickListKeys } from './keys';
import { distinctFormIds, parseReleases, resolvePickListBody } from './release-pick-list.logic';
import { withParcelPatched } from './run-session.logic';

export type PickList = components['schemas']['PickList'];
export type Parcel = components['schemas']['Parcel'];
export type SessionPickList =
  paths['/api/v1/sessions/{sessionId}/pick-list']['get']['responses'][200]['content']['application/json'];
export type Reconciliation =
  paths['/api/v1/sessions/{sessionId}/pick-list']['post']['responses'][200]['content']['application/json'];
export type PrintPickList =
  paths['/api/v1/pick-lists/{id}/print']['get']['responses'][200]['content']['application/json'];
export type ListenerSheet =
  paths['/api/v1/sessions/{sessionId}/listener-sheet']['get']['responses'][200]['content']['application/json'];
export type SmsSummary =
  paths['/api/v1/sessions/{sessionId}/sms-summary']['get']['responses'][200]['content']['application/json'];
export type SmsReminderResult =
  paths['/api/v1/sessions/{sessionId}/sms-reminders']['post']['responses'][200]['content']['application/json'];
export type SmsThread =
  paths['/api/v1/referrals/{id}/sms-messages']['get']['responses'][200]['content']['application/json'];
export type SmsMessage = components['schemas']['SmsMessage'];
export type SmsInboxMessage = components['schemas']['SmsInboxMessage'];
export type SmsCandidateParcel = components['schemas']['SmsCandidateParcel'];
export type SmsAttentionSummary = components['schemas']['SmsAttentionSummary'];
export type StockRequirement =
  paths['/api/v1/sessions/{sessionId}/stock-requirement']['get']['responses'][200]['content']['application/json'];
export type StockRequirementLine = components['schemas']['StockRequirementLine'];
export type StockRequirementSummary =
  paths['/api/v1/pick-lists/stock-requirement-summary']['get']['responses'][200]['content']['application/json'];
export type StockRequirementSummaryLine = components['schemas']['StockRequirementSummaryLine'];
export type SessionReferralDetails = components['schemas']['SessionReferralDetails'];
export type SessionModelSummary = components['schemas']['SessionModelSummary'];

export interface PreparePickListsInput {
  /** Inclusive session-date window, expressed as London calendar dates. */
  readonly from: string;
  readonly to: string;
}

export interface PreparePickListsResult {
  /** Open sessions reconciled; a POST is deliberately idempotent. */
  readonly preparedSessionCount: number;
}

export function useSessionReferralDetails(sessionId: string) {
  return useQuery({
    queryKey: pickListKeys.referralDetails(sessionId),
    enabled: sessionId !== '',
    queryFn: (): Promise<SessionReferralDetails> =>
      unwrap(
        api.GET('/api/v1/sessions/{sessionId}/referral-details', {
          params: { path: { sessionId } },
        }),
      ),
  });
}

/** The narrow, current-grid answer used only by the team-lead model summary. */
export function useSessionModelSummary(sessionId: string) {
  return useQuery({
    queryKey: pickListKeys.modelSummary(sessionId),
    enabled: sessionId !== '',
    queryFn: (): Promise<SessionModelSummary> =>
      unwrap(
        api.GET('/api/v1/sessions/{sessionId}/model-summary', {
          params: { path: { sessionId } },
        }),
      ),
  });
}
type PreferenceLines = NonNullable<
  NonNullable<
    paths['/api/v1/sessions/{sessionId}/pick-list']['post']['requestBody']
  >['content']['application/json']['preferenceLines']
>;
type PickListInformationEntries = NonNullable<
  NonNullable<
    paths['/api/v1/sessions/{sessionId}/pick-list']['post']['requestBody']
  >['content']['application/json']['pickListInformation']
>;

function fetchSessionPickList(sessionId: string): Promise<SessionPickList> {
  return unwrap(
    api.GET('/api/v1/sessions/{sessionId}/pick-list', {
      params: { path: { sessionId } },
    }),
  );
}

/**
 * Invalidates everything under `pickListKeys.all` except the entries a
 * mutation has just written from the server's own answer (`writeFromResponse`,
 * which refetches them itself if it could not write). Those are already
 * correct; invalidating them too would re-read the session's whole pick list
 * — the most expensive read the API has — to learn what the response said.
 */
function invalidatePickListsExcept(queryClient: QueryClient, ...written: readonly QueryKey[]) {
  const keep = new Set(written.map((key) => hashKey(key)));
  return queryClient.invalidateQueries({
    queryKey: pickListKeys.all,
    predicate: (query) => !keep.has(query.queryHash),
  });
}

/**
 * Writes a mutation's answer into one cached payload — unless that payload is
 * being fetched right now, when it is refetched instead.
 *
 * **The in-flight read predates the write and would land on top of it.**
 * "Mark as checked" saves the household's lines first, which starts a re-read
 * of the list; the review is posted while that read is still running, and a
 * patch written now would be overwritten by the older answer a moment later,
 * putting the button back. Invalidating cancels that read and starts one that
 * follows the write.
 */
function writeFromResponse<T>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  update: (cached: T | undefined) => T | undefined,
) {
  if (queryClient.isFetching({ queryKey, exact: true }) > 0) {
    void queryClient.invalidateQueries({ queryKey, exact: true });
    return;
  }
  queryClient.setQueryData<T>(queryKey, update);
}

export function useSessionPickList(sessionId: string) {
  return useQuery({
    queryKey: pickListKeys.session(sessionId),
    enabled: sessionId !== '',
    queryFn: () => fetchSessionPickList(sessionId),
  });
}

/**
 * What the session asks for off the shelves, against what is on them.
 *
 * **Asked for, never fetched with the screen.** It is one line per stock item
 * the session's parcels between them call for, and a team lead wants it once,
 * when they are about to go and look — so it is read when the panel is opened
 * rather than on every visit to a session.
 *
 * **No `staleTime`**, against the client's minute everywhere else. Both halves
 * of the comparison move under it: a parcel's quantity is edited on this very
 * screen, and `quantityOnHand` changes with a stock take, an adjustment or an
 * attendance outcome recorded on another volunteer's phone. Somebody acts on
 * this figure by walking to a shelf, so closing the panel and opening it again
 * has to ask again rather than repeat the answer from when the session opened.
 *
 * Shelf order is the server's default and is left alone: the reason to read
 * this is to walk the warehouse once.
 */
export function useSessionStockRequirement(sessionId: string, enabled: boolean) {
  return useQuery({
    queryKey: pickListKeys.stockRequirement(sessionId),
    enabled: enabled && sessionId !== '',
    staleTime: 0,
    queryFn: (): Promise<StockRequirement> =>
      unwrap(
        api.GET('/api/v1/sessions/{sessionId}/stock-requirement', {
          params: { path: { sessionId } },
        }),
      ),
  });
}

/**
 * What every still-open session needs through an inclusive calendar-date
 * cut-off. The server returns requirements, not a shortfall: the caller joins
 * current stock at the point the shopping list is calculated.
 *
 * This is deliberately opt-in. It is an administrator planning report and a
 * potentially expensive aggregate, not data the run-session workflow needs.
 */
export function useStockRequirementSummary(upTo: string, enabled: boolean) {
  return useQuery({
    queryKey: pickListKeys.stockRequirementSummary(upTo),
    enabled: enabled && upTo !== '',
    staleTime: 0,
    queryFn: (): Promise<StockRequirementSummary> =>
      unwrap(
        api.GET('/api/v1/pick-lists/stock-requirement-summary', {
          params: { query: { upTo, order: 'category' } },
        }),
      ),
  });
}

/**
 * Creates any missing parcels for every open session in a date window before a
 * cross-session requirement is read. The server cannot do this in bulk: the
 * browser owns the reviewed preference rules and has to resolve them against
 * the live stock catalogue for each session.
 *
 * Requests are sequential on purpose. A hall's connection should never have a
 * month's worth of referral payloads racing at once, and a failure stops the
 * operation before a partial aggregate can be presented as complete.
 */
export function usePreparePickLists() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ from, to }: PreparePickListsInput): Promise<PreparePickListsResult> => {
      const [{ sessions }, { items: stockItems }] = await Promise.all([
        unwrap(api.GET('/api/v1/sessions', { params: { query: { from, to } } })),
        unwrap(
          api.GET('/api/v1/stock/items', {
            params: { query: { includeInactive: 'true', order: 'category' } },
          }),
        ),
      ]);
      const openSessions = sessions.filter(
        (session) => session.status === 'planned' || session.status === 'in_progress',
      );

      // Every open session's referrals, gathered before any release is
      // fetched or any pick list generated — so a release shared by several
      // sessions is fetched once, and a failure here leaves nothing posted.
      const referralsBySession = new Map<string, readonly Referral[]>();
      for (const session of openSessions) {
        const { referrals } = await unwrap(
          api.GET('/api/v1/referrals', { params: { query: { sessionId: session.id } } }),
        );
        referralsBySession.set(session.id, referrals);
      }

      const formIds = distinctFormIds([...referralsBySession.values()].flat());
      const releases =
        formIds.length === 0 ? [] : parseReleases(await fetchConfigurationReleasesBulk(formIds));
      for (const session of openSessions) {
        const referrals = referralsBySession.get(session.id) ?? [];
        const { preferenceLines, pickListInformation } = resolvePickListBody(
          referrals,
          stockItems,
          releases,
        );
        await unwrap(
          api.POST('/api/v1/sessions/{sessionId}/pick-list', {
            params: { path: { sessionId: session.id } },
            body: {
              preferenceLines: [...preferenceLines],
              ...(pickListInformation.length === 0
                ? {}
                : { pickListInformation: [...pickListInformation] }),
            },
          }),
        );
      }
      return { preparedSessionCount: openSessions.length };
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: pickListKeys.all });
      void queryClient.invalidateQueries({ queryKey: sessionKeys.lists() });
    },
  });
}

/**
 * The sole role-scoped response that gives a team lead the referral reason.
 * It belongs to the listener sheet only: do not reuse it for referrals or pick
 * lists, where the reason remains deliberately absent.
 */
export function useListenerSheet(sessionId: string) {
  return useQuery({
    queryKey: pickListKeys.listener(sessionId),
    enabled: sessionId !== '',
    queryFn: (): Promise<ListenerSheet> =>
      unwrap(
        api.GET('/api/v1/sessions/{sessionId}/listener-sheet', {
          params: { path: { sessionId } },
        }),
      ),
  });
}

/**
 * `poll` is the session still being run.
 *
 * The SMS contract explicitly makes this the sole polling target while the
 * run-session screen is open; all other queries keep the global no-poll rule.
 * **That exception is for a session in progress and does not survive it** — on a
 * finished session the unread count cannot change, so polling it would be a
 * request every five seconds, on a hall's wifi, for an answer already known.
 */
export function useSmsSummary(sessionId: string, poll: boolean) {
  return useQuery({
    queryKey: pickListKeys.smsSummary(sessionId),
    enabled: sessionId !== '',
    queryFn: (): Promise<SmsSummary> =>
      unwrap(
        api.GET('/api/v1/sessions/{sessionId}/sms-summary', { params: { path: { sessionId } } }),
      ),
    refetchInterval: poll ? 5_000 : false,
  });
}

export function useSmsThread(referralId: string, enabled: boolean) {
  return useQuery({
    queryKey: pickListKeys.smsThread(referralId),
    enabled: enabled && referralId !== '',
    queryFn: (): Promise<SmsThread> =>
      unwrap(
        api.GET('/api/v1/referrals/{id}/sms-messages', { params: { path: { id: referralId } } }),
      ),
  });
}

export function useSendSmsReminders() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      unwrap(
        api.POST('/api/v1/sessions/{sessionId}/sms-reminders', { params: { path: { sessionId } } }),
      ),
    // Message counts and reminder times only; no parcel changes.
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: pickListKeys.sms() }),
  });
}

export function useMarkSmsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (referralId: string) =>
      unwrapVoid(
        api.POST('/api/v1/referrals/{id}/sms-messages/read', {
          params: { path: { id: referralId } },
        }),
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: pickListKeys.sms() }),
  });
}

export function useReplyBySms() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ referralId, body }: { referralId: string; body: string }): Promise<SmsMessage> =>
      unwrap(
        api.POST('/api/v1/referrals/{id}/sms-messages', {
          params: { path: { id: referralId } },
          body: { body },
        }),
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: pickListKeys.sms() }),
  });
}

export function useSmsInbox() {
  return useQuery({
    queryKey: pickListKeys.smsInbox(),
    queryFn: () => unwrap(api.GET('/api/v1/sms-messages')),
  });
}

/**
 * The dashboard's administrator-only count. Unlike the run-session summary,
 * this is not the sanctioned polling target, so it uses the normal query policy.
 */
export function useSmsAttentionSummary(enabled: boolean) {
  return useQuery({
    queryKey: pickListKeys.smsAttentionSummary(),
    enabled,
    queryFn: (): Promise<SmsAttentionSummary> =>
      unwrap(api.GET('/api/v1/sms-messages/attention-summary')),
    // Dashboard alerts need to notice a new reply without spending a hall
    // wifi connection on constant traffic. TanStack Query pauses this interval
    // in a background tab; it resumes only while the dashboard is foreground.
    refetchInterval: 5 * 60_000,
    refetchIntervalInBackground: false,
  });
}

/**
 * Replies to a number with no referral thread — a loose reply or a referrer —
 * by naming one of its inbound messages; the server texts the number that
 * message came from, so the client never sends one. Never answer a referrer
 * through a candidate referral instead: that files the reply on one
 * household's thread, where a team leader would see it (`API.md`, "Replying
 * to a number").
 */
export function useReplyToSmsInboxMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ messageId, body }: { messageId: string; body: string }): Promise<SmsMessage> =>
      unwrap(
        api.POST('/api/v1/sms-messages/{id}/replies', {
          params: { path: { id: messageId } },
          body: { body },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: pickListKeys.smsInbox() });
    },
  });
}

/**
 * Opening a number's conversation in the administrator inbox: marks read, in
 * one call, everything unread from that number that is an administrator's to
 * read. The server leaves an `active_session` reply unread for its team
 * leader, so this is never the Normal tab's to call. `messageId` is any
 * inbound reply in the conversation.
 */
export function useMarkSmsThreadRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) =>
      unwrapVoid(
        api.POST('/api/v1/sms-messages/{id}/thread/read', {
          params: { path: { id: messageId } },
        }),
      ),
    // A closed session's reply counts on its own `sms-summary` as well as the
    // inbox and the dashboard's attention summary, all under `sms()`.
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: pickListKeys.sms() }),
  });
}

/**
 * Creates the pick lists the listener sheet was refused for, so it can be asked
 * for again.
 *
 * **Everything is read afresh.** The refusal proves this tab may hold an
 * apparently fresh but now old referral list, and a referral missing from the
 * body would get its parcel without its preference lines — which are never
 * added afterwards, because existing parcels are not changed.
 *
 * The listener sheet is re-read as part of this mutation, so the screen never
 * has a moment of "finished generating, still showing the refusal".
 */
export function useGenerateMissingPickLists() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId: string): Promise<Reconciliation> => {
      const [{ referrals }, { items: stockItems }] = await Promise.all([
        unwrap(api.GET('/api/v1/referrals', { params: { query: { sessionId } } })),
        unwrap(
          api.GET('/api/v1/stock/items', {
            params: { query: { includeInactive: 'true', order: 'category' } },
          }),
        ),
      ]);
      const formIds = distinctFormIds(referrals);
      const releases =
        formIds.length === 0 ? [] : parseReleases(await fetchConfigurationReleasesBulk(formIds));

      const { preferenceLines, pickListInformation } = resolvePickListBody(
        referrals,
        stockItems,
        releases,
      );
      return unwrap(
        api.POST('/api/v1/sessions/{sessionId}/pick-list', {
          params: { path: { sessionId } },
          body: {
            preferenceLines: [...preferenceLines],
            ...(pickListInformation.length === 0
              ? {}
              : { pickListInformation: [...pickListInformation] }),
          },
        }),
      );
    },
    onSuccess: async (_result, sessionId) => {
      void queryClient.invalidateQueries({ queryKey: referralKeys.list({ sessionId }) });
      void queryClient.invalidateQueries({ queryKey: sessionKeys.detail(sessionId) });
      void queryClient.invalidateQueries({ queryKey: sessionKeys.lists() });
      await queryClient.invalidateQueries({ queryKey: pickListKeys.all });
    },
  });
}

/**
 * Which referral-id set the Client List last reconciled `sessionId` for, or
 * `null`. Written by `useReconcilePickList` on success only, so a failed
 * `POST` is tried again on the next visit.
 *
 * `gcTime: Infinity` because nothing observes this entry — without it the
 * memory would be collected five minutes after the Clients tab was left, and
 * coming back from a long print would reconcile again for nothing.
 */
export function useReconciledReferrals() {
  const queryClient = useQueryClient();
  queryClient.setQueryDefaults(pickListKeys.reconciledReferrals(), { gcTime: Infinity });
  return useCallback(
    (sessionId: string): string | null =>
      queryClient.getQueryData<string>(pickListKeys.reconciledReferralsFor(sessionId)) ?? null,
    [queryClient],
  );
}

/** POST is deliberately the entry action: it creates any late, uncovered parcels. */
export function useReconcilePickList(onPickListReady?: (sessionId: string) => void) {
  const queryClient = useQueryClient();
  queryClient.setQueryDefaults(pickListKeys.reconciledReferrals(), { gcTime: Infinity });
  return useMutation({
    mutationFn: ({
      sessionId,
      preferenceLines,
      pickListInformation,
    }: {
      sessionId: string;
      preferenceLines: PreferenceLines;
      pickListInformation: PickListInformationEntries;
      /** The referral-id set this call was composed from, remembered on success. */
      referralSet: string;
    }): Promise<Reconciliation> =>
      unwrap(
        api.POST('/api/v1/sessions/{sessionId}/pick-list', {
          params: { path: { sessionId } },
          body: {
            preferenceLines,
            ...(pickListInformation.length === 0 ? {} : { pickListInformation }),
          },
        }),
      ),
    onSuccess: async (result, { referralSet }) => {
      // This is part of opening a runnable session, not a best-effort cache
      // refresh. Do the read here so a successful POST is always followed by
      // the GET that supplies the client workspace.
      const pickListQueryKey = pickListKeys.session(result.sessionId);
      /*
       * **Cancel before reading, and read outside the cache before writing
       * into it — `fetchQuery` alone is not safe here.** `RunSessionTabs`
       * (shared layout chrome, mounted before this mutation even starts) reads
       * this same key unconditionally to know whether Print is ready, so by
       * the time a session's pick list is first created there is almost
       * always already a request in flight for a 404 that predates it.
       * `queryClient.fetchQuery` joins an in-flight fetch for the same key
       * rather than starting a fresh one (`Query.fetch` in
       * `@tanstack/query-core`), so it would return that stale 404 — and even
       * writing fresh data with `setQueryData` first does not fully close the
       * gap, because that stale fetch, left to resolve on its own later,
       * still dispatches an `error` action that flips the query back to
       * `status: 'error'` even though `data` stays populated. Cancelling it
       * first (`revert: true`, the default) makes it resolve silently instead
       * of dispatching anything, which is what actually closes the race.
       */
      await queryClient.cancelQueries({ queryKey: pickListQueryKey });
      const pickList = await fetchSessionPickList(result.sessionId);
      queryClient.setQueryData(pickListQueryKey, pickList);
      /*
       * **Only now is the list shown and the visit remembered.** Either one
       * before the read above would put the cached list on screen with live
       * buttons while that read was still running outside the cache, where
       * `writeFromResponse` cannot see it — so a tap patched in meanwhile would
       * be overwritten by this older answer, and the tick would vanish.
       *
       * A referral the server is still waiting on preferences for is not done
       * with, so the next visit asks again rather than taking it as settled.
       */
      if ((result.referralsAwaitingPreferences ?? 0) === 0)
        queryClient.setQueryData(
          pickListKeys.reconciledReferralsFor(result.sessionId),
          referralSet,
        );
      onPickListReady?.(result.sessionId);
      void queryClient.invalidateQueries({ queryKey: sessionKeys.detail(result.sessionId) });
      void queryClient.invalidateQueries({ queryKey: sessionKeys.lists() });
    },
  });
}

/**
 * **The session's pick list is patched, not re-read** — see
 * `withParcelPatched`. Everything else under the root is still invalidated:
 * an outcome moves stock, so the stock check must ask again.
 */
export function useRecordAttendance() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      attendance,
    }: {
      id: string;
      attendance: 'attended' | 'no_show';
      sessionId: string;
    }) =>
      unwrap(
        api.POST('/api/v1/parcels/{id}/attendance', {
          params: { path: { id } },
          body: { attendance },
        }),
      ),
    onSuccess: (_, { id, attendance, sessionId }) => {
      const listKey = pickListKeys.session(sessionId);
      writeFromResponse<SessionPickList>(queryClient, listKey, (list) =>
        withParcelPatched(list, id, { attendance }),
      );
      void invalidatePickListsExcept(queryClient, listKey);
      void queryClient.invalidateQueries({ queryKey: sessionKeys.all });
    },
  });
}

/** Patches the session's pick list from the answer, as `useRecordAttendance` does. */
export function useReviewParcel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ parcelId }: { parcelId: string; sessionId: string }) =>
      unwrap(api.POST('/api/v1/parcels/{id}/review', { params: { path: { id: parcelId } } })),
    onSuccess: ({ id, reviewedAt }, { sessionId }) => {
      const listKey = pickListKeys.session(sessionId);
      writeFromResponse<SessionPickList>(queryClient, listKey, (list) =>
        withParcelPatched(list, id, { reviewedAt }),
      );
      void invalidatePickListsExcept(queryClient, listKey);
    },
  });
}

export function useSetParcelLine() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      parcelId,
      stockItemId,
      quantity,
    }: {
      parcelId: string;
      stockItemId: string;
      quantity: number;
    }) =>
      unwrap(
        api.PUT('/api/v1/parcels/{id}/lines', {
          params: { path: { id: parcelId } },
          body: { stockItemId, quantity },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: pickListKeys.all });
    },
  });
}

/**
 * The picker edits a whole parcel locally, then saves once. The server's
 * current line endpoint is deliberately idempotent, so sending only the
 * changed lines makes retrying a failed save safe.
 */
export function useSetParcelLines() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      parcelId,
      lines,
    }: {
      parcelId: string;
      lines: readonly { stockItemId: string; quantity: number }[];
    }) => {
      await Promise.all(
        lines.map((line) =>
          unwrapVoid(
            api.PUT('/api/v1/parcels/{id}/lines', {
              params: { path: { id: parcelId } },
              body: line,
            }),
          ),
        ),
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: pickListKeys.all });
    },
  });
}

export function usePrintPickList(pickListId: string) {
  return useQuery({
    queryKey: pickListKeys.print(pickListId),
    enabled: pickListId !== '',
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: (): Promise<PrintPickList> =>
      unwrap(api.GET('/api/v1/pick-lists/{id}/print', { params: { path: { id: pickListId } } })),
  });
}

/**
 * The answer is the updated `PickList`, which is the only thing recording a
 * print changes — so it is written into the two cached payloads that carry it
 * rather than re-reading both, every parcel and every line, straight after the
 * sheets were fetched to print them.
 */
export function useMarkPickListPrinted() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (pickListId: string): Promise<PickList> =>
      unwrap(api.POST('/api/v1/pick-lists/{id}/print', { params: { path: { id: pickListId } } })),
    onSuccess: (pickList) => {
      const listKey = pickListKeys.session(pickList.sessionId);
      const printKey = pickListKeys.print(pickList.id);
      writeFromResponse<SessionPickList>(queryClient, listKey, (list) =>
        list === undefined ? undefined : { ...list, pickList },
      );
      writeFromResponse<PrintPickList>(queryClient, printKey, (sheets) =>
        sheets === undefined ? undefined : { ...sheets, pickList },
      );
      void invalidatePickListsExcept(queryClient, listKey, printKey);
    },
  });
}

export function useConfirmSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      unwrap(
        api.POST('/api/v1/sessions/{sessionId}/confirm', {
          params: { path: { sessionId } },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: pickListKeys.all });
      void queryClient.invalidateQueries({ queryKey: sessionKeys.all });
    },
  });
}
