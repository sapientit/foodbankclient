import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useAuth } from '../../../auth/auth-context';
import { ConfirmDialog } from '../../../components/confirm-dialog';
import { EmptyState } from '../../../components/empty-state';
import { ErrorNotice } from '../../../components/error-notice';
import { HouseholdCompositionGrid } from '../../../components/household-composition-grid';
import { BoxIcon, CalendarIcon, ClipboardCheckIcon } from '../../../components/icons';
import { PageHeader } from '../../../components/page-header';
import { SessionListFilters } from '../../../components/session-list-filters';
import { SessionTable } from '../../../components/session-table';
import { Spinner } from '../../../components/spinner';
import { Toast } from '../../../components/toast';
import { useToast } from '../../../components/use-toast';
import { classNames } from '../../../lib/class-names';
import {
  ApiError,
  describeApiError,
  isNotFound,
  missingParcelReferralIds,
  pendingPickNumbers,
} from '../../../lib/errors';
import { formatSessionDate, formatTimeRange, londonToday } from '../../../lib/london-time';
import { deliveryLabel, standingFromCapacity } from '../../../lib/session-description';
import { useSession, useSessions, type Session } from '../../sessions/queries';
import { sessionKeys } from '../../sessions/keys';
import {
  filterSessionsByStatus,
  readSessionListSelection,
} from '../../sessions/session-list-filters.logic';
import { useStockItems, type StockItem } from '../../stock/queries';
import { useConfigurationReleasesBulk } from '../../configuration-releases/queries';
import {
  useReferralFormDefinitionFor,
  useReferrals,
  useReferralOptionSources,
} from '../../referrals/queries';
import { referralKeys } from '../../referrals/keys';
import { describeAnswers } from '../../referrals/referral-answers.logic';
import {
  EMPTY_REFERRAL_FORM_DEFINITION,
  dynamicQuestions,
  needsOptionSources,
} from '../../referrals/referral-form-definition';
import { householdCompositionForDisplay } from '../../referrals/household-composition';
import {
  useConfirmSession,
  useMarkPickListPrinted,
  usePrintPickList,
  useReconcilePickList,
  useReconciledReferrals,
  useRecordAttendance,
  useReviewParcel,
  useSessionPickList,
  useSetParcelLines,
  type Parcel,
} from '../queries';
import { pickListKeys } from '../keys';
import {
  COMPLETE_SESSION_AWAITING_PARCELS_REASON,
  COMPLETE_SESSION_UNAVAILABLE_REASON,
  FIRST_TIME_MARKER,
  PRINT_UNAVAILABLE_REASON,
  STOCK_CHECK_UNAVAILABLE_REASON,
  allParcelsReviewed,
  attendedLabel,
  isCurrentParcel,
  isSessionReadOnly,
  missedLabel,
  parcelStatus,
  referralsAwaitingParcels,
  voucherInstructionLabel,
} from '../run-session.logic';
import { SmsRemindersAction } from './sms-panel';
import styles from './run-sessions-screen.module.css';
import { StockCheckPanel } from './stock-check-panel';
import { validatePreferenceRules } from '../preference-rules';
import {
  anyReleaseNeedsOptionSources,
  distinctFormIds,
  parseReleases,
  resolvePickListBody,
} from '../release-pick-list.logic';
import {
  countPickListInformationLines,
  firstPrintPageHasStockCapacity,
  splitPrintLinesIntoFourPages,
} from '../pick-list-print.logic';
import { composeInformationForPickers } from '../pick-list-information';

/**
 * The operational view: no session or referral maintenance controls live here.
 *
 * **Open sessions by default, including ones already in the past.**
 * `screenDetails.md`: outcomes and details are routinely completed after the
 * event — the Saturday session gets its no-shows recorded on the Monday — so a
 * list that stopped at today would hide exactly the sessions with work left on
 * them. Open means `planned` or `in_progress`.
 *
 * Administrators can include completed and cancelled sessions to read the
 * record. Team leads cannot: closed sessions and the referrals in them are
 * absent from their API responses, including direct session routes.
 */
export function RunSessionsScreen() {
  const { state } = useAuth();
  const [searchParams] = useSearchParams();
  const selection = readSessionListSelection(searchParams, londonToday());
  const sessions = useSessions({ from: selection.from, to: selection.to });
  const canShowCompleted = state.status === 'signed-in' && state.user.role === 'admin';
  const shown = filterSessionsByStatus(
    sessions.data ?? [],
    canShowCompleted && selection.showCompleted,
  );

  return (
    <div className={styles.page}>
      <div className={styles.headerCard}>
        <PageHeader icon={<CalendarIcon />} title="Client List" />
      </div>
      <p className={styles.listIntro}>
        Select the session you are running. Pick lists are prepared when you open it.
      </p>
      <section aria-label="Session filters" className={styles.listFiltersCard}>
        <SessionListFilters showCompletedControl={canShowCompleted} />
      </section>
      {sessions.isPending && <Spinner label="Loading sessions…" />}
      {sessions.isError && (
        <ErrorNotice error={sessions.error} onRetry={() => void sessions.refetch()} />
      )}
      {sessions.isSuccess &&
        (shown.length === 0 ? (
          <EmptyState
            headline="No sessions to show"
            sentence={
              canShowCompleted && selection.showCompleted
                ? 'Nothing falls between these dates. Try widening them.'
                : canShowCompleted
                  ? 'Nothing left to run between these dates. Try widening them, or tick Show completed to look back.'
                  : 'Nothing left to run between these dates. Try widening them.'
            }
          />
        ) : (
          <section aria-label="Session results" className={styles.listResults}>
            <SessionTable
              caption={
                canShowCompleted && selection.showCompleted
                  ? 'Sessions in this date range, completed ones included'
                  : 'Open sessions in this date range'
              }
              emphasiseCaption={!selection.showCompleted}
              hrefFor={(session) => `/run-sessions/${session.id}`}
              sessions={shown}
              tone="session"
            />
          </section>
        ))}
    </div>
  );
}

/**
 * Which session this screen is about, as four aligned columns: the date, the
 * hours, whether it is collection only, and how many households are booked.
 *
 * **Columns rather than a sentence**, settled by Pete on 2026-08-16. A team
 * lead reads this at a glance while a hall fills up, and the parts that matter
 * sit in the same place every time rather than moving with the length of what
 * came before them. The third column stays empty for an ordinary session, which
 * is what keeps the fourth in line down a list.
 *
 * The location is gone — one hall, so it was the same words every time. See
 * `src/lib/session-description.ts`.
 */
export function SessionLine({ session }: { session: Session }) {
  return (
    <p className={styles.sessionLine}>
      <span>{formatSessionDate(session.sessionDate)}</span>
      <span className={styles.sessionHours}>
        {formatTimeRange(session.startTime, session.durationMinutes)}
      </span>
      <span>{deliveryLabel(standingFromCapacity(session.deliveryCapacity))}</span>
      <span>{session.booked} booked</span>
    </p>
  );
}

/**
 * The three things a team lead does to the session as a whole that still live
 * on the Clients tab: sending SMS reminders, the stock check, and the one tap
 * that closes the session. Print all pick lists, Listener sheet and the Run
 * sheet (formerly Referral details) moved out to the tab strip on 2026-08-30 — `screenDetails.md`, "Session
 * processing" — because they are places to look, not actions taken on the
 * session; these two stay here because both depend on state this tab shows
 * (a pick list's review, a client's outcome) and mean nothing on another tab.
 *
 * **`aria-disabled`, not `disabled`, for both unavailable controls.** A
 * disabled button leaves the tab order, so a keyboard or screen-reader user
 * meets a control that has silently become nothing at all and never reaches
 * the sentence explaining why. These stay focusable and carry the reason as
 * their description, and — settled alongside the tab strip — now also repeat
 * that reason as a toast if pressed anyway, for a team lead who tried the
 * control before reading the sentence under it. `complete.isPending` is the
 * one real `disabled` left, because that is a control that genuinely works
 * and is busy.
 *
 * The reasons sit under the row rather than beside the control they belong
 * to: in the row they broke the alignment that is the point of grouping
 * these, and `aria-describedby` ties each to its own without relying on
 * proximity.
 *
 * **Also carries the reason the Print tab is unavailable, though the Print
 * control itself is not in this component any more.** `screenDetails.md` is
 * explicit that a sentence on *this* tab says why, for all three controls,
 * including Print — a sighted team lead scanning the Clients tab needs to see
 * why the Print tab is greyed without first navigating to it and pressing a
 * dead control. The tab strip's own Print button carries the same reason in
 * a self-contained `aria-label` rather than `aria-describedby`, because it is
 * shared chrome rendered on all five tabs and this paragraph exists only on
 * this one — a screen-reader user must get the reason from wherever they are,
 * not only from Clients. The two are deliberately not unified onto one
 * mechanism.
 */
function SessionActions({
  allOutcomesRecorded,
  completeUnavailableReason,
  completing,
  onComplete,
  onToggleStockCheck,
  readOnly,
  readyToPrint,
  sessionId,
  stockCheckOpen,
  stockCheckPanelId,
}: {
  readonly allOutcomesRecorded: boolean;
  readonly completeUnavailableReason: string;
  readonly completing: boolean;
  readonly onComplete: () => void;
  readonly onToggleStockCheck: () => void;
  readonly readOnly: boolean;
  readonly readyToPrint: boolean;
  readonly sessionId: string;
  readonly stockCheckOpen: boolean;
  readonly stockCheckPanelId: string;
}) {
  const completeReasonId = useId();
  const stockCheckReasonId = useId();
  const completeUnavailable = !readOnly && !allOutcomesRecorded;
  const stockCheckUnavailable = !readOnly && !readyToPrint;
  const printUnavailable = !readOnly && !readyToPrint;
  const { message: toastMessage, show: showToast } = useToast();

  return (
    <>
      <div className={styles.actions}>
        {!readOnly && <SmsRemindersAction sessionId={sessionId} />}
        {/* **Gone on a finished session, not greyed.** Settled by Pete on
            2026-08-17. The comparison answers "what does this session ask for,
            and is it on the shelves" — a question with a use before the doors
            open and none afterwards, because an attended household's stock has
            already left `quantityOnHand` while its parcel still counts towards
            what was needed, so every line would read as a shortage that never
            happened. Unlike Complete Session, this one is not waiting for
            anything a team lead could do, so there is no sentence to keep
            reachable and nothing to explain. */}
        {readOnly ? null : stockCheckUnavailable ? (
          <button
            aria-describedby={stockCheckReasonId}
            aria-disabled
            onClick={() => {
              showToast(STOCK_CHECK_UNAVAILABLE_REASON);
            }}
            type="button"
          >
            Stock check
          </button>
        ) : (
          <button
            aria-controls={stockCheckPanelId}
            aria-expanded={stockCheckOpen}
            onClick={onToggleStockCheck}
            type="button"
          >
            Stock check
          </button>
        )}
        {/* Absent rather than unavailable once the session is closed: after
            `POST /sessions/{id}/confirm` there is no override to offer, and a
            dead button on a session from three weeks ago only invites somebody
            to wonder what is wrong. */}
        {readOnly ? null : allOutcomesRecorded ? (
          /*
           * `aria-disabled` while the request is in flight, not `disabled` —
           * the same reason as the two unavailable controls, and the same shape
           * the SMS panel already uses for `Send SMS reminders`. A real
           * `disabled` takes the control out of the tab order the instant it is
           * pressed, so somebody who activated it by keyboard loses their place
           * and hears nothing at all until the screen re-renders. The guard is
           * what stops a second press submitting twice.
           */
          <button
            aria-disabled={completing}
            onClick={() => {
              if (completing) return;
              onComplete();
            }}
            type="button"
          >
            {completing ? 'Completing session…' : 'Complete session'}
          </button>
        ) : (
          <button
            aria-describedby={completeReasonId}
            aria-disabled
            onClick={() => {
              showToast(completeUnavailableReason);
            }}
            type="button"
          >
            Complete session
          </button>
        )}
      </div>
      {(printUnavailable || stockCheckUnavailable || completeUnavailable) && (
        <div className={styles.hints}>
          {/* No id/aria-describedby here: the control this explains, the Print
              tab, is not on this page's DOM subtree — it is a sibling in
              `RunSessionTabs`. This paragraph is for the sighted team lead
              reading the Clients tab, same as the two below it. */}
          {printUnavailable && <p>{PRINT_UNAVAILABLE_REASON}</p>}
          {stockCheckUnavailable && <p id={stockCheckReasonId}>{STOCK_CHECK_UNAVAILABLE_REASON}</p>}
          {completeUnavailable && <p id={completeReasonId}>{completeUnavailableReason}</p>}
        </div>
      )}
      <Toast message={toastMessage} />
    </>
  );
}

export function PickListPrintScreen() {
  const { sessionId = '' } = useParams();
  const session = useSession(sessionId);
  const list = useSessionPickList(sessionId);
  const currentParcels = (list.data?.parcels ?? []).filter(isCurrentParcel);
  const readyToPrint = list.data !== undefined && allParcelsReviewed(currentParcels);
  const print = usePrintPickList(readyToPrint ? list.data.pickList.id : '');
  const markPrinted = useMarkPickListPrinted();
  const printed = useRef<string | null>(null);
  const [manualPrintRequest, setManualPrintRequest] = useState<{
    id: string;
    sequence: number;
  } | null>(null);
  const manualPrintSequence = useRef(0);
  const handledManualPrintSequence = useRef<number | null>(null);
  const readOnly = session.data === undefined ? null : isSessionReadOnly(session.data.status);
  /*
   * Each sheet's Information for pickers is composed from its parcel's own
   * form release, so the sheets wait for every release in play — and for the
   * reason lookup, if a question marked for pickers chooses from it — rather
   * than print without them, or with an id where a word should be. The print
   * dialog opening is what waits, not just the render: an automatic print is
   * the whole point of this screen.
   */
  // Keyed on the ids themselves, so a refetched list naming the same releases
  // is not a new set to wait for.
  const formIdKey = distinctFormIds((list.data?.parcels ?? []).filter(isCurrentParcel)).join(',');
  const formIds = useMemo(() => (formIdKey === '' ? [] : formIdKey.split(',')), [formIdKey]);
  const releases = useConfigurationReleasesBulk(formIds);
  const parsedReleases = useMemo(() => {
    if (formIds.length === 0) return [];
    return releases.data === undefined ? undefined : parseReleases(releases.data);
  }, [formIds, releases.data]);
  const reasons = useReferralOptionSources(
    parsedReleases !== undefined && anyReleaseNeedsOptionSources(parsedReleases),
  );
  /*
   * A household whose release did not come back would print without its
   * marked answers — an allergy line missing from a sheet that reads as
   * complete. So the sheets are held back instead.
   */
  const missingRelease =
    parsedReleases !== undefined &&
    formIds.some((formId) => !parsedReleases.some((release) => release.formId === formId));
  // A sheet with no session parcel to join to would lose its whole block.
  const unjoinedSheet =
    print.data?.parcels.some(
      (sheet) =>
        currentParcels.some((current) => current.pickNumber === sheet.pickNumber) &&
        !(list.data?.parcels ?? []).some((parcel) => parcel.pickNumber === sheet.pickNumber),
    ) ?? false;
  /*
   * The pick list admin notes are read from the session's parcels, not the
   * print payload, and an administrator may have changed them from another
   * device since this tab cached the list. So the list is fetched afresh when
   * the screen opens, and the print dialog waits for that, as it does for the
   * releases.
   */
  const [listFresh, setListFresh] = useState(false);
  const refetchList = list.refetch;
  useEffect(() => {
    if (sessionId === '') return;
    let current = true;
    void refetchList().then(() => {
      if (current) setListFresh(true);
    });
    return () => {
      current = false;
    };
  }, [refetchList, sessionId]);
  const informationReady =
    listFresh &&
    parsedReleases !== undefined &&
    !missingRelease &&
    !unjoinedSheet &&
    !reasons.isPending &&
    !reasons.isError;
  const definitionFor = (formId: string | null) =>
    parsedReleases?.find((release) => release.formId === formId)?.definition ?? null;
  const overflowingPickNumbers =
    !informationReady || print.data === undefined
      ? []
      : print.data.parcels
          .filter((parcel) =>
            currentParcels.some((current) => current.pickNumber === parcel.pickNumber),
          )
          .flatMap((parcel) => {
            const sessionParcel = (list.data?.parcels ?? []).find(
              (candidate) => candidate.pickNumber === parcel.pickNumber,
            );
            const information =
              sessionParcel === undefined
                ? null
                : composeInformationForPickers(
                    sessionParcel,
                    definitionFor(sessionParcel.formId),
                    reasons.sources,
                  );
            return splitPrintLinesIntoFourPages(
              parcel.lines,
              countPickListInformationLines(information),
            ).overflows
              ? [parcel.pickNumber]
              : [];
          });
  const printingBlockedByOverflow = overflowingPickNumbers.length > 0;
  const openPrintDialog = useCallback(
    (pickListId: string) => {
      /*
       * **The sheets still render; the record of a print does not get written.**
       * `POST /pick-lists/{id}/print` is a `409` on a confirmed list, and there
       * is nothing to record anyway — a reprint of a session that is finished is
       * somebody wanting to read what was picked, not the session's first sheets
       * going to paper. `firstPrintedAt` must keep saying when they did.
       */
      if (!readOnly) markPrinted.mutate(pickListId);
      window.print();
    },
    [markPrinted, readOnly],
  );

  useEffect(() => {
    if (
      readOnly !== null &&
      informationReady &&
      print.data !== undefined &&
      !printingBlockedByOverflow &&
      printed.current !== print.data.pickList.id
    ) {
      printed.current = print.data.pickList.id;
      openPrintDialog(print.data.pickList.id);
    }
  }, [informationReady, openPrintDialog, print.data, printingBlockedByOverflow, readOnly]);

  const requestCurrentPrint = useCallback(() => {
    // Both halves of the sheet, so a reprint carries today's admin notes too.
    void Promise.all([print.refetch(), refetchList()]).then(([result]) => {
      if (result.data !== undefined) {
        manualPrintSequence.current += 1;
        setManualPrintRequest({
          id: result.data.pickList.id,
          sequence: manualPrintSequence.current,
        });
      }
    });
  }, [print, refetchList]);

  useEffect(() => {
    if (
      manualPrintRequest === null ||
      !informationReady ||
      printingBlockedByOverflow ||
      print.data?.pickList.id !== manualPrintRequest.id ||
      handledManualPrintSequence.current === manualPrintRequest.sequence
    )
      return;
    handledManualPrintSequence.current = manualPrintRequest.sequence;
    openPrintDialog(manualPrintRequest.id);
  }, [
    informationReady,
    manualPrintRequest,
    openPrintDialog,
    print.data,
    printingBlockedByOverflow,
  ]);

  if (session.isPending || list.isPending || (readyToPrint && print.isPending))
    return <Spinner label="Preparing print sheets…" />;
  if (session.isError)
    return <ErrorNotice error={session.error} onRetry={() => void session.refetch()} />;
  if (list.isError) return <ErrorNotice error={list.error} onRetry={() => void list.refetch()} />;
  if (!readyToPrint)
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<ClipboardCheckIcon />} title="Pick lists" />
        </div>
        <section aria-label="Pick list details" className={styles.card}>
          <p role="alert">Check every pick list before printing.</p>
        </section>
      </div>
    );
  if (print.isError)
    return <ErrorNotice error={print.error} onRetry={() => void print.refetch()} />;
  if (releases.isError && releases.data === undefined)
    return <ErrorNotice error={releases.error} onRetry={() => void releases.refetch()} />;
  if (missingRelease || (listFresh && unjoinedSheet))
    return (
      <p role="alert">
        The details behind one of these households&rsquo; information for pickers could not be
        loaded, so the sheets are held back rather than printed without it. Reload the page to try
        again.
      </p>
    );
  if (reasons.isError)
    return <ErrorNotice error={reasons.error} onRetry={() => void reasons.refetch()} />;
  if (print.data === undefined || !informationReady)
    return <Spinner label="Preparing print sheets…" />;
  if (printingBlockedByOverflow)
    return (
      <div className={styles.tabPage}>
        <div className={classNames(styles.headerCard, styles.screenOnly)}>
          <PageHeader icon={<ClipboardCheckIcon />} title="Pick lists" />
        </div>
        <section aria-label="Pick list printing" className={styles.card}>
          <p role="alert">
            {`Pick ${overflowingPickNumbers
              .map((pickNumber) => `#${String(pickNumber)}`)
              .join(
                ', ',
              )} cannot fit on two double-sided sheets. Reduce its stock lines, or ask an administrator to shorten Information for pickers; no items have been left off.`}
          </p>
        </section>
      </div>
    );
  return (
    <div className={styles.tabPage}>
      <div className={classNames(styles.headerCard, styles.screenOnly)}>
        <PageHeader
          icon={<ClipboardCheckIcon />}
          title="Pick lists"
          action={
            <button
              onClick={() => {
                requestCurrentPrint();
              }}
              type="button"
            >
              Open print dialog
            </button>
          }
        />
      </div>
      <section aria-label="Pick lists" className={styles.printSheets}>
        {print.data.parcels
          .filter((parcel) =>
            currentParcels.some((current) => current.pickNumber === parcel.pickNumber),
          )
          .map((parcel) => {
            const sessionParcel = list.data.parcels.find(
              (candidate) => candidate.pickNumber === parcel.pickNumber,
            );
            const householdComposition =
              sessionParcel === undefined
                ? null
                : householdCompositionForDisplay(sessionParcel.answers);
            const information =
              sessionParcel === undefined
                ? null
                : composeInformationForPickers(
                    sessionParcel,
                    definitionFor(sessionParcel.formId),
                    reasons.sources,
                  );
            const informationLines = countPickListInformationLines(information);
            const firstPageHasStockCapacity = firstPrintPageHasStockCapacity(
              informationLines,
              parcel.lines[0],
            );
            const { pages: printPages } = splitPrintLinesIntoFourPages(
              parcel.lines,
              informationLines,
            );
            return (
              <section className={styles.printSheet} key={parcel.pickNumber}>
                <header className={styles.printHeader}>
                  <div className={styles.printIdentity}>
                    <h1 className={styles.pickNumber}>
                      #{parcel.pickNumber} {parcel.refereeFirstName ?? 'Unknown'}{' '}
                      {parcel.refereeSurname ?? ''}
                    </h1>
                    <section
                      aria-label="Team lead instructions"
                      className={styles.teamLeadInstructions}
                    />
                  </div>
                  {parcel.isDelivery && (
                    <p className={styles.delivery}>
                      DELIVERY
                      <br />
                      {parcel.deliveryAddress}
                      <br />
                      {parcel.deliveryPostcode}
                      <br />
                      {parcel.deliveryPhone}
                    </p>
                  )}
                  {householdComposition !== null && (
                    <HouseholdCompositionGrid
                      ageBands={householdComposition.ageBands}
                      composition={householdComposition.composition}
                    />
                  )}
                </header>
                {information !== null && (
                  /* Composed exactly as the client workspace shows it, so the
                     team lead has seen what the picker will read. Headed for
                     the picker holding this sheet, who is the "picker" that
                     label names. */
                  <section
                    aria-label="Information for pickers"
                    className={styles.pickListInformation}
                  >
                    <h2>Information for pickers</h2>
                    <p>{information}</p>
                  </section>
                )}
                <div className={styles.printLinePages}>
                  {printPages.map((page, pageIndex) => (
                    <div
                      className={classNames(
                        styles.printLinePage,
                        pageIndex === 1 && !firstPageHasStockCapacity
                          ? styles.printLinePageAfterInformation
                          : undefined,
                      )}
                      key={pageIndex}
                    >
                      <p className={classNames(styles.printPageLabel, styles.screenOnly)}>
                        Printed page {pageIndex + 1} of {printPages.length}
                      </p>
                      {pageIndex > 0 && (
                        <p className={styles.printContinuationHeader}>
                          Pick #{parcel.pickNumber} — {parcel.refereeFirstName ?? 'Unknown'}{' '}
                          {parcel.refereeSurname ?? ''} — page {pageIndex + 1} of{' '}
                          {printPages.length}
                        </p>
                      )}
                      <div className={styles.printLineColumns}>
                        {page.map((column, columnIndex) => (
                          <table
                            aria-label={`Picking items, page ${String(pageIndex + 1)}, column ${String(columnIndex + 1)}`}
                            className={styles.printLines}
                            key={columnIndex}
                          >
                            <thead className={styles.visuallyHidden}>
                              <tr>
                                <th scope="col">Item</th>
                                <th scope="col">Quantity</th>
                              </tr>
                            </thead>
                            <tbody>
                              {column.map((line) => (
                                <tr key={line.stockItemId}>
                                  <th scope="row">
                                    {line.name}
                                    {line.description !== null && (
                                      <span className={styles.printLineDescription}>
                                        {line.description}
                                      </span>
                                    )}
                                  </th>
                                  <td>{line.quantity}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
      </section>
    </div>
  );
}

export function RunSessionDetailScreen() {
  const { sessionId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { state: authState } = useAuth();
  /*
   * **An administrator can open a household's referral from its name here; a
   * team lead cannot.** Settled by Pete on 2026-08-17. The referral screen is
   * administrator work — checking, amending, cancelling — and is not on a team
   * lead's menu, so offering the name as a link to somebody who has no business
   * on that screen is a dead end dressed as a control.
   *
   * **Read from the role, and that is right here.** The rule against gating on
   * the signed-in role is about *fields* on a referral, which are absent rather
   * than `null` and must be gated on reading the object. This is navigation —
   * whether to offer a way through to another screen — which is exactly what
   * `screenDetails.md` means by roles driving menus. The route itself is not
   * role-guarded, and the server's check on the signed token stays the only one
   * that means anything.
   */
  const canOpenReferral = authState.status === 'signed-in' && authState.user.role === 'admin';
  const isTeamLead = authState.status === 'signed-in' && authState.user.role === 'team_lead';
  const session = useSession(sessionId);
  /** `null` while the session is still loading — not yet known to be either. */
  const readOnly = session.data === undefined ? null : isSessionReadOnly(session.data.status);
  /*
   * The stock check is asked for rather than shown. It is a second request, and
   * the answer is a table long enough to push the client list — the thing this
   * screen is for — off a phone.
   */
  const stockCheckPanelId = useId();
  const [stockCheckOpen, setStockCheckOpen] = useState(false);
  // staleTime 0: a referral that lands in this session must be in this list
  // before pick-list generation reads it below — see `useReferrals`'s comment.
  const referrals = useReferrals({ sessionId }, true, 0);
  const stockItems = useStockItems();
  const requestedReadOnly = useRef<string | null>(null);
  /**
   * The referral-id set this screen last reconciled for, keyed with the
   * session id so switching sessions always differs. The server now defers
   * creating a parcel for any referral missing from a call's `preferenceLines`
   * (`referralsAwaitingPreferences`) rather than creating one without
   * preferences, so a referral added to the session while this screen stays
   * open — the Sylvia Webb incident, 2026-12-09 — must trigger another
   * reconcile call once it is in `referrals.data`, not just the one on mount.
   */
  const reconciledReferralsFor = useRef<string | null>(null);
  /*
   * The ref above starts empty every time this screen mounts — that is, every
   * time a team lead comes back from Print or the Run sheet — so on its own it
   * sent the `POST` and the follow-up `GET` again on each return. This is the
   * same memory kept for the visit (`screenDetails.md`, "Session processing":
   * moving between a session's tabs is not opening it again).
   */
  const reconciledReferrals = useReconciledReferrals();
  const [pickListSessionId, setPickListSessionId] = useState('');
  const reconcile = useReconcilePickList(setPickListSessionId);
  /*
   * The releases named by this session's own referrals — never "the current
   * one", per `schema.d.ts`'s note on `Referral.formId`. `parsedReleases` is
   * `[]`, not `undefined`, the moment there is nothing to fetch: a disabled
   * query never resolves out of "pending" on its own, and a session with no
   * referrals — or none with a known release — must not wait forever for a
   * request it will never make.
   */
  const formIds = useMemo(() => distinctFormIds(referrals.data ?? []), [referrals.data]);
  const releases = useConfigurationReleasesBulk(formIds);
  const parsedReleases = useMemo(() => {
    if (formIds.length === 0) return [];
    return releases.data === undefined ? undefined : parseReleases(releases.data);
  }, [formIds, releases.data]);
  const publishedRelease = useMemo(
    () => parsedReleases?.find((release) => release.status === 'published'),
    [parsedReleases],
  );
  /**
   * Only the published release a referral in this session actually names can
   * block preparation. The bundled JSON is a local authoring/test fixture;
   * validating it here would make a published correction depend on a client
   * deployment. `resolvePickListBody` repeats this check before generating.
   */
  const publishedReleaseHealth = useMemo(
    () =>
      stockItems.data === undefined || publishedRelease === undefined
        ? null
        : validatePreferenceRules(
            stockItems.data,
            publishedRelease.rules,
            publishedRelease.definition,
          ),
    [stockItems.data, publishedRelease],
  );
  const preferenceRuleErrors = useMemo(
    () => publishedReleaseHealth?.errors ?? [],
    [publishedReleaseHealth],
  );
  // Order-insensitive, so a refetch that returns the same households in a
  // different order is not a new set to reconcile for.
  const referralsKey = useMemo(
    () =>
      `${sessionId}:${[...(referrals.data ?? [])]
        .map((referral) => referral.id)
        .sort()
        .join(',')}`,
    [sessionId, referrals.data],
  );

  /*
   * Already reconciled for exactly these households on an earlier visit this
   * sign-in: read the list, skip the `POST`. Derived rather than set from the
   * effect, and true across a background refetch of the referrals because the
   * key is built from the data on screen; a household joining or leaving
   * changes the key, and the effect below reconciles again.
   */
  const alreadyReconciled =
    readOnly === false &&
    sessionId !== '' &&
    referrals.data !== undefined &&
    reconciledReferrals(sessionId) === referralsKey;
  useEffect(() => {
    /*
     * **A finished session is read, never reconciled.** `POST` on a confirmed
     * pick list is not refused — the server locks the list and answers `200`
     * having created nothing — so an unguarded screen would look like it worked
     * while making a pointless write every time somebody looked back at a
     * session, with no error anywhere to say so. The `GET` is enabled directly
     * instead of waiting on a mutation that must not happen.
     *
     * Nothing here waits for referrals, stock or the preference rules either.
     * Those exist to compose the request body; making a completed session
     * unreadable because a rule names a stock item that has since been retired
     * would lose the record of a session that has already happened.
     */
    if (readOnly === true && sessionId !== '' && requestedReadOnly.current !== sessionId) {
      requestedReadOnly.current = sessionId;
      setPickListSessionId(sessionId);
      return;
    }

    if (
      readOnly === false &&
      sessionId !== '' &&
      reconciledReferralsFor.current !== referralsKey &&
      !alreadyReconciled &&
      referrals.data !== undefined &&
      !referrals.isFetching &&
      stockItems.data !== undefined &&
      parsedReleases !== undefined &&
      !releases.isError &&
      preferenceRuleErrors.length === 0 &&
      !reconcile.isPending
    ) {
      reconciledReferralsFor.current = referralsKey;
      setPickListSessionId('');
      const { preferenceLines, pickListInformation } = resolvePickListBody(
        referrals.data,
        stockItems.data,
        parsedReleases,
      );
      reconcile.mutate({
        sessionId,
        preferenceLines: [...preferenceLines],
        pickListInformation: [...pickListInformation],
        referralSet: referralsKey,
      });
    }
  }, [
    parsedReleases,
    preferenceRuleErrors,
    readOnly,
    alreadyReconciled,
    reconcile,
    referrals.data,
    referrals.isFetching,
    referralsKey,
    releases.isError,
    sessionId,
    stockItems.data,
  ]);

  const listSessionId = alreadyReconciled ? sessionId : pickListSessionId;
  const pickList = useSessionPickList(listSessionId);
  /*
   * When this screen opened. Skipping the `POST` must not mean showing a list
   * that is known to be out of date: a referral cancelled elsewhere marks the
   * cached list stale, and painting it while the refetch runs would put a
   * household that is no longer coming on screen with live buttons. So on
   * arrival a stale list waits for an answer newer than this; a refetch later
   * in the visit — after a save, say — keeps the list on screen as before.
   */
  const [openedAt] = useState(() => Date.now());
  const awaitingFreshList =
    alreadyReconciled && pickList.isStale && pickList.dataUpdatedAt < openedAt;
  const complete = useConfirmSession();

  // The four queries behind reconciliation are only needed to compose the
  // request body, so a read-only session neither waits for them nor fails on
  // them: what is on screen is a record of a session that already happened.
  const preparing = readOnly !== true;

  if (
    session.isPending ||
    (preparing && (referrals.isPending || stockItems.isPending || parsedReleases === undefined)) ||
    (preparing && reconcile.isPending && pickList.data === undefined) ||
    (preparing && reconcile.isSuccess && pickList.isPending) ||
    // Coming back to an already-reconciled session whose cached list is gone or out of date.
    (preparing && alreadyReconciled && (pickList.isPending || awaitingFreshList)) ||
    (readOnly === true && pickList.isPending)
  ) {
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<CalendarIcon />} title="Client List" />
        </div>
        <Spinner label={readOnly === true ? 'Loading the session…' : 'Preparing pick lists…'} />
      </div>
    );
  }
  if (session.isError)
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<CalendarIcon />} title="Client List" />
        </div>
        <ErrorNotice error={session.error} onRetry={() => void session.refetch()} />
      </div>
    );
  if (preparing && referrals.isError)
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<CalendarIcon />} title="Client List" />
        </div>
        <ErrorNotice error={referrals.error} onRetry={() => void referrals.refetch()} />
      </div>
    );
  if (preparing && stockItems.isError)
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<CalendarIcon />} title="Client List" />
        </div>
        <ErrorNotice error={stockItems.error} onRetry={() => void stockItems.refetch()} />
      </div>
    );
  if (preparing && releases.isError)
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<CalendarIcon />} title="Client List" />
        </div>
        <ErrorNotice error={releases.error} onRetry={() => void releases.refetch()} />
      </div>
    );
  if (preparing && preferenceRuleErrors.length > 0)
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<CalendarIcon />} title="Client List" />
        </div>
        <div role="alert">
          <h2>Pick-list rules need attention</h2>
          <p>Ask an administrator to fix these rules before preparing the pick lists:</p>
          <ul>
            {preferenceRuleErrors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      </div>
    );
  if (preparing && reconcile.isError)
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<CalendarIcon />} title="Client List" />
        </div>
        <ErrorNotice error={reconcile.error} />
      </div>
    );
  /*
   * A session that never had a pick list — cancelled before anybody opened it —
   * is a `404` on the read, and reads as an empty session rather than as a
   * failure. Only worth saying on a read-only session: while one is being run
   * the `GET` follows a `POST` that has just created the list.
   */
  const noPickList = readOnly === true && pickList.isError && isNotFound(pickList.error);
  if (pickList.isError && !noPickList)
    return (
      <div className={styles.tabPage}>
        <div className={styles.headerCard}>
          <PageHeader icon={<CalendarIcon />} title="Client List" />
        </div>
        {/* Why the session cannot be changed is said once, on the tab strip's
            shared chrome (`RunSessionLayout`) — not repeated here. */}
        <ErrorNotice error={pickList.error} onRetry={() => void pickList.refetch()} />
      </div>
    );
  /*
   * **Never render one session's households under another session's heading.**
   *
   * The pick list is fetched through `listSessionId`, which an effect sets,
   * while the heading comes straight from the route. Moving between two
   * sessions does not remount this screen, so on the render after the route
   * changes the two disagree for one paint — and if the previous session's pick
   * list is still cached (a minute's `staleTime`, and going back and forth
   * between two sessions is ordinary), nothing above is pending, so the old
   * parcels would render under the new session's date. Names, outcomes and
   * pick-list information, on the wrong session.
   *
   * The same rule `ParcelPanel`'s `key={parcel.id}` enforces one level down, on
   * the household rather than the session, and for the same reason.
   */
  if (listSessionId !== sessionId) return null;
  if (pickList.data === undefined && !noPickList) return null;
  const currentParcels = (pickList.data?.parcels ?? []).filter(isCurrentParcel);
  // Every parcel the list has at all, cancelled included — a cancelled
  // parcel still means this referral was given one, not that it is awaiting
  // one. `referrals.data` is never undefined here: `preparing` (and so this
  // branch) requires it, same as `stockItems.data` and `parsedReleases` above.
  const awaitingParcels = referralsAwaitingParcels(
    referrals.data ?? [],
    pickList.data?.parcels ?? [],
  );
  const allOutcomesRecorded =
    awaitingParcels.length === 0 &&
    currentParcels.every((parcel) => parcel.attendance !== 'pending');
  const completeUnavailableReason =
    awaitingParcels.length > 0
      ? COMPLETE_SESSION_AWAITING_PARCELS_REASON
      : COMPLETE_SESSION_UNAVAILABLE_REASON;
  // Voucher dates are administrator-only. The server instead derives an
  // instruction for every parcel in an in-range session, which lets team leads
  // see whether the scheme applies without receiving the dates themselves.
  const voucherSchemeApplies = currentParcels.some((parcel) => parcel.voucherInstruction !== null);
  const readyToPrint = pickList.data !== undefined && allParcelsReviewed(currentParcels);
  /*
   * The panel follows the control rather than the state behind it. A late
   * referral reconciled in arrives unreviewed, which takes the check away — and
   * an open panel whose button has become unavailable is a panel with nothing
   * left to close it, still showing a total that no longer holds.
   */
  const stockCheckOnScreen = stockCheckOpen && readOnly === false && readyToPrint;

  return (
    <div className={styles.tabPage}>
      <div className={styles.headerCard}>
        <PageHeader icon={<CalendarIcon />} title="Client List" />
      </div>
      {readOnly === false && (
        <section aria-label="Session actions" className={styles.card}>
          {reconcile.data !== undefined &&
            pickList.data !== undefined &&
            (reconcile.data.parcelsCreated ?? 0) > 0 && (
              <p className={styles.reconciledNotice} role="status">
                {reconcile.data.parcelsCreated} new pick list
                {reconcile.data.parcelsCreated === 1 ? '' : 's'}{' '}
                {pickList.data.pickList.firstPrintedAt === null
                  ? 'created.'
                  : 'created — print again to include them.'}
              </p>
            )}
          {/*
           * Guessed wording and placement — not settled with Pete.
           * `OPEN-QUESTIONS.md` Q56 owns this guess. Without it, a household
           * the server is withholding a parcel for (because its preferences
           * have not been resolved yet) is invisible on this screen: it is
           * simply absent from the table below, with nothing to say so.
           */}
          {awaitingParcels.length > 0 && (
            <p className={styles.reconciledNotice} role="status">
              {awaitingParcels.length} client{awaitingParcels.length === 1 ? '' : 's'} on this
              session do{awaitingParcels.length === 1 ? 'es' : ''} not have a pick list yet — reopen
              this tab to try again.
            </p>
          )}
          <SessionActions
            allOutcomesRecorded={allOutcomesRecorded}
            completeUnavailableReason={completeUnavailableReason}
            completing={complete.isPending}
            onComplete={() => {
              complete.mutate(sessionId, {
                onSuccess: () => {
                  if (!isTeamLead) return;
                  // A just-confirmed session has ceased to exist for this
                  // role. Commit the route change before removing its cache:
                  // awaiting `navigate` is not enough because this router's
                  // imperative navigation can return void, leaving its
                  // referral observer mounted for one microtask and able to
                  // recreate the query just removed.
                  flushSync(() => {
                    void navigate('/run-sessions', { replace: true });
                  });
                  queryClient.removeQueries({ queryKey: sessionKeys.all });
                  queryClient.removeQueries({ queryKey: referralKeys.all });
                  queryClient.removeQueries({ queryKey: pickListKeys.all });
                },
              });
            }}
            onToggleStockCheck={() => {
              setStockCheckOpen((open) => !open);
            }}
            readOnly={false}
            readyToPrint={readyToPrint}
            sessionId={sessionId}
            stockCheckOpen={stockCheckOnScreen}
            stockCheckPanelId={stockCheckPanelId}
          />
          {complete.error !== null && <SessionRefusal error={complete.error} />}
          {/* Between the actions and the client list: it answers a question about
              the session as a whole, and it belongs under the control that opened
              it rather than below twenty households. */}
          <StockCheckPanel id={stockCheckPanelId} open={stockCheckOnScreen} sessionId={sessionId} />
        </section>
      )}
      <section aria-labelledby="clients-heading" className={styles.card}>
        <h2 id="clients-heading">Clients</h2>
        {currentParcels.length === 0 ? (
          <p>No clients on this session.</p>
        ) : (
          /*
           * Focusable, because a table that scrolls sideways on a phone is
           * unreachable by keyboard otherwise — the same wrapper `SessionTable`
           * uses, and this is the screen a volunteer runs a hall from.
           */
          <div
            className={styles.clientsTableWrap}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The scrollable table needs a keyboard focus target.
            tabIndex={0}
          >
            <table className={styles.clientsTable}>
              {/* Named for anyone who cannot see the `Clients` heading above it,
                  and drawn only for them: the heading is already saying this. */}
              <caption className={styles.visuallyHidden}>Clients on this session</caption>
              <thead>
                <tr>
                  <th scope="col">Pick #</th>
                  <th scope="col">Client</th>
                  <th className={styles.compactColumn} scope="col">
                    First?
                  </th>
                  {voucherSchemeApplies && (
                    <th className={styles.compactColumn} scope="col">
                      Voucher
                    </th>
                  )}
                  <th scope="col">Status</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {currentParcels.map((parcel) => (
                  <ClientRow
                    canOpenReferral={canOpenReferral}
                    key={parcel.id}
                    parcel={parcel}
                    readOnly={readOnly === true}
                    sessionId={sessionId}
                    voucherSchemeApplies={voucherSchemeApplies}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/**
 * Why a session would not close.
 *
 * `POST /sessions/{id}/confirm` refuses while anybody is still unmarked, and
 * that is now two distinct lists, both named here: `details.pendingPickNumbers`
 * (a parcel exists but has no outcome) and `details.missingParcels` (a
 * referral holding a place with no parcel on the list at all — see
 * `referralsAwaitingParcels`). **Those are the whole point of showing this**:
 * a team leader at the end of a session needs to know who is missing, not
 * that something went wrong, and there is no override to offer instead.
 *
 * `completeUnavailableReason` already gates the button on both, so this is
 * only reachable in a race between that check and the server's — which is
 * exactly why it went unnoticed that the button did nothing at all, before
 * `pendingPickNumbers` was handled here. `ErrorNotice` handles everything
 * else this call can fail with, including a `409` that arrives without
 * either list.
 */
const PICK_NUMBER_LIST = new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' });

function SessionRefusal({ error }: { error: unknown }) {
  if (!(error instanceof ApiError)) return <ErrorNotice error={error} />;

  const pending = pendingPickNumbers(error) ?? [];
  const missing = missingParcelReferralIds(error) ?? [];
  if (pending.length === 0 && missing.length === 0) return <ErrorNotice error={error} />;

  return (
    <div className={styles.refusal} role="alert">
      <p>{describeApiError(error)}</p>
      {pending.length > 0 && (
        <p>
          Still to be marked:{' '}
          <strong>{PICK_NUMBER_LIST.format(pending.map((number) => `#${String(number)}`))}</strong>.
        </p>
      )}
      {missing.length > 0 && (
        <p>
          {missing.length} client{missing.length === 1 ? '' : 's'} still{' '}
          {missing.length === 1 ? 'does' : 'do'} not have a pick list. Reopen the Clients tab to try
          again.
        </p>
      )}
    </div>
  );
}

/** The household on a parcel, with whatever part of the name the server sent. */
function parcelName(parcel: Parcel): string {
  return [parcel.refereeFirstName ?? 'Unknown', parcel.refereeSurname ?? ''].join(' ').trim();
}

/** `pick #3, Ada Rowe` — how one row is told from another out loud. */
function describeParcel(parcel: Parcel): string {
  return `pick #${String(parcel.pickNumber)}, ${parcelName(parcel)}`;
}

/**
 * What opening a reviewed household's pick list now does — which is not the
 * same thing all session. Until an outcome is recorded the lines can still be
 * changed; after one they cannot, and a link still saying Amend would send a
 * team lead in to find every quantity locked with nothing saying why.
 */
function pickListLabel(parcel: Parcel): string {
  return parcel.attendance === 'pending' ? 'Amend Pick list' : 'View Pick list';
}

function ClientRow({
  canOpenReferral,
  parcel,
  readOnly,
  sessionId,
  voucherSchemeApplies,
}: {
  canOpenReferral: boolean;
  parcel: Parcel;
  readOnly: boolean;
  sessionId: string;
  voucherSchemeApplies: boolean;
}) {
  const attendance = useRecordAttendance();
  const status = parcelStatus(parcel);
  const reviewed = parcel.reviewedAt !== null;
  const voucherLabel =
    parcel.voucherInstruction === null ? '' : voucherInstructionLabel(parcel.voucherInstruction);
  return (
    <>
      <tr>
        {/* The pick number heads the row: it is what matches a sheet in a hall to
          a line on this screen, and it is what the refusal to close the session
          names. Its own column so the numbers align down one edge rather than
          moving with the length of the name before them. */}
        <th className={styles.pickCell} scope="row">
          #{parcel.pickNumber}
        </th>
        {/* The household's referral, opened by their name — the same screen the
          referral list and the search reach. An id in the path and never a
          name: see `.claude/rules/pii-security.md`. Plain text for a team lead,
          for whom that screen is not a task. */}
        <td>
          {canOpenReferral ? (
            <Link to={`/referrals/${parcel.referralId}`}>{parcelName(parcel)}</Link>
          ) : (
            parcelName(parcel)
          )}
        </td>
        <td className={styles.compactColumn}>
          {parcel.firstTimeMarker !== null && (
            <span className={styles.status} data-status={parcel.firstTimeMarker}>
              {FIRST_TIME_MARKER[parcel.firstTimeMarker]}
            </span>
          )}
        </td>
        {voucherSchemeApplies && (
          <td className={styles.compactColumn}>
            {voucherLabel !== '' && <span className={styles.status}>{voucherLabel}</span>}
          </td>
        )}
        <td>
          <span className={styles.status} data-status={status.state}>
            {status.label}
          </span>
        </td>
        <td>
          {/* On a finished session the workspace is still worth opening — it is
            where the parcel's contents are — but there is nothing left to
            review, so the link says what it now does. */}
          {readOnly ? (
            <Link
              className={classNames(styles.pickListLink, 'button-link')}
              to={`/run-sessions/${sessionId}/clients/${parcel.id}`}
            >
              View Pick list
            </Link>
          ) : !reviewed && parcel.attendance === 'pending' ? (
            <Link
              className={classNames(styles.pickListLink, 'button-link')}
              to={`/run-sessions/${sessionId}/clients/${parcel.id}`}
            >
              Check pick list
            </Link>
          ) : (
            /*
             * Named for the household, not just the outcome. Every row renders the
             * same two words, so a screen reader's list of buttons on a session of
             * twenty is twenty identical pairs — and the pick number and name that
             * tell them apart are in neighbouring cells, which do not reach the
             * accessible name. These are the buttons that decide whether a
             * household is recorded as fed, so the wrong one is not a cosmetic
             * mistake.
             *
             * The visible words come first, because that is what somebody using
             * voice control says.
             */
            <div className={styles.rowActions}>
              <button
                aria-label={`${attendedLabel(parcel)} — ${describeParcel(parcel)}`}
                disabled={attendance.isPending}
                onClick={() => {
                  attendance.mutate({ id: parcel.id, attendance: 'attended', sessionId });
                }}
                type="button"
              >
                {attendedLabel(parcel)}
              </button>
              <button
                aria-label={`${missedLabel(parcel)} — ${describeParcel(parcel)}`}
                disabled={attendance.isPending}
                onClick={() => {
                  attendance.mutate({ id: parcel.id, attendance: 'no_show', sessionId });
                }}
                type="button"
              >
                {missedLabel(parcel)}
              </button>
              {/*
               * The way back into the household's pick list, which reviewing used
               * to take away. Reviewing settles the quantities; it does not close
               * the list — the server keeps the lines editable right up to the
               * session being confirmed, and a stock check answering that an item
               * is short is exactly the moment a team lead needs to go back in and
               * take it out of a bag. Recording an outcome is the step that stops
               * the parcel changing, because by then its stock has moved, so from
               * there the same link only reads.
               *
               * Named for the household like the buttons beside it: three controls
               * a row, twenty rows, and the pick number and name that tell them
               * apart sit in neighbouring cells that no accessible name reaches.
               */}
              <Link
                aria-label={`${pickListLabel(parcel)} — ${describeParcel(parcel)}`}
                className={classNames(styles.pickListLink, 'button-link')}
                to={`/run-sessions/${sessionId}/clients/${parcel.id}`}
              >
                {pickListLabel(parcel)}
              </Link>
            </div>
          )}
        </td>
      </tr>
      {Boolean(parcel.picklistAdmin?.trim()) && (
        <tr className={styles.picklistAdminRow}>
          <td
            aria-label={`Pick list notes for ${describeParcel(parcel)}: ${parcel.picklistAdmin ?? ''}`}
            colSpan={voucherSchemeApplies ? 6 : 5}
          >
            <OtherAnswer
              label={`Pick list notes for ${describeParcel(parcel)}, scrolls`}
              text={parcel.picklistAdmin ?? ''}
            />
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * A compact operational note, wrapped and
 * held to two lines so that one long answer cannot stretch every row;
 * anything longer scrolls within the cell. `screenDetails.md`, "#Session processing".
 *
 * **Focusable only while it actually scrolls.** A scrolling box the keyboard
 * cannot reach hides the rest of the answer from anyone not using a pointer,
 * but a tab stop on every short answer would add one to every row of a list a
 * team lead tabs through all session. So it measures, and becomes a named,
 * focusable group only when there is something to scroll to — and then marks
 * its lower edge, because a phone's hidden scrollbar gives no other sign that a
 * third line is there.
 */
function OtherAnswer({ text, label }: { text: string; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const measure = () => {
      // A pixel's tolerance: rounding can leave exactly three lines a fraction over.
      setScrolls(element.scrollHeight - element.clientHeight > 1);
    };
    measure();
    // A narrower window wraps the same answer onto more lines.
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [text]);

  return (
    <div
      aria-label={scrolls ? label : undefined}
      className={styles.otherAnswer}
      data-scrolls={scrolls}
      ref={ref}
      // A group rather than a region: a landmark per household would fill a
      // screen reader's landmark list with names.
      role={scrolls ? 'group' : undefined}
      tabIndex={scrolls ? 0 : undefined}
    >
      {text}
    </div>
  );
}

/** The focused workspace for one household; the client list deliberately stays on its own page. */
export function RunSessionClientScreen() {
  const { sessionId = '', parcelId = '' } = useParams();
  const session = useSession(sessionId);
  const navigate = useNavigate();
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  const pickList = useSessionPickList(sessionId);

  if (session.isPending || pickList.isPending)
    return (
      <div className={styles.page}>
        <Spinner label="Loading client…" />
      </div>
    );
  if (session.isError)
    return (
      <div className={styles.page}>
        <ErrorNotice error={session.error} onRetry={() => void session.refetch()} />
      </div>
    );
  if (pickList.isError)
    return (
      <div className={styles.page}>
        <ErrorNotice error={pickList.error} onRetry={() => void pickList.refetch()} />
      </div>
    );
  const parcel = pickList.data.parcels.find(
    (candidate) => candidate.id === parcelId && isCurrentParcel(candidate),
  );
  if (parcel === undefined)
    return (
      <div className={styles.page}>
        <EmptyState headline="Client not found" sentence="Return to the session client list." />
      </div>
    );

  const runAction = (action: () => void) => {
    if (hasUnsavedChanges) setPendingAction(() => action);
    else action();
  };
  const linkTo = (path: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (!hasUnsavedChanges) return;
    event.preventDefault();
    runAction(() => {
      void navigate(path);
    });
  };
  return (
    <div className={styles.page}>
      {/* The pick number and the household, first thing on the screen and only
          once. A team lead arrives here from the client list holding a bag, and
          this is the line that says which one — so the panel below no longer
          repeats it as a heading of its own.

          The adults/children pair used to sit here and no longer does. Those
          two numbers are the grid's axes rather than a description of the
          household — an adult is anyone over 11 and the under-fives are in
          neither count — so read off a heading they say something untrue about
          the people the bag is for. The composition grid below says it properly.

          Printing is deliberately absent: it is a whole-session action, and the
          client list is where it lives. Offering it here put the one control
          that commits every sheet to paper next to the one household this
          screen is about. */}
      <div className={styles.headerCard}>
        <PageHeader
          icon={<BoxIcon />}
          title={`Pick #${String(parcel.pickNumber)}: ${parcelName(parcel)}`}
        />
      </div>
      <SessionLine session={session.data} />
      <p>
        <Link onClick={linkTo(`/run-sessions/${sessionId}`)} to={`/run-sessions/${sessionId}`}>
          Back to clients
        </Link>
      </p>
      {/* Keyed on the parcel, and that is load-bearing rather than tidy. The
          panel seeds its draft quantities from `parcel` once, when it
          mounts. Without the key, moving between two households on this route
          reuses the instance, so the second household is shown — and saved —
          holding the first one's pick list. */}
      <ParcelPanel
        key={parcel.id}
        onDirtyChange={setHasUnsavedChanges}
        onPendingActionHandled={() => {
          setPendingAction(null);
        }}
        parcel={parcel}
        pendingAction={pendingAction}
        readOnly={isSessionReadOnly(session.data.status)}
        sessionId={sessionId}
      />
    </div>
  );
}

function ParcelPanel({
  parcel,
  readOnly,
  pendingAction,
  onPendingActionHandled,
  onDirtyChange,
  sessionId,
}: {
  parcel: Parcel;
  readOnly: boolean;
  /** Names the cached pick list a review is written into. */
  sessionId: string;
  pendingAction: (() => void) | null;
  onPendingActionHandled: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const review = useReviewParcel();
  const saveLines = useSetParcelLines();
  const stockItems = useStockItems('shelf');
  /*
   * The release this parcel's answers were actually given to, never
   * whichever is active now — the same `schema.d.ts` note on `formId` as the
   * referral it comes from.
   */
  const form = useReferralFormDefinitionFor(parcel.formId);
  const definition = form.kind === 'ready' ? form.definition : EMPTY_REFERRAL_FORM_DEFINITION;
  // Only the preferences and the questions marked for pickers are shown here,
  // so the lookup is fetched only if one of *them* chooses from it — which none
  // do today. It is what keeps an id off the screen if the charity ever marks
  // one that does, and every card shares the one cached query rather than
  // making a request each.
  const reasons = useReferralOptionSources(
    needsOptionSources(
      dynamicQuestions(definition).filter(
        (question) => question.preference || question.pickListInformation === true,
      ),
    ),
  );
  const [savedLines, setSavedLines] = useState(() => toDraftLines(parcel.lines));
  const [draftLines, setDraftLines] = useState(() => toDraftLines(parcel.lines));
  const [showUnselectedStockItems, setShowUnselectedStockItems] = useState(false);
  // A recorded outcome stops the parcel changing, but does not stop it being
  // corrected. Only closing the containing session locks both.
  const parcelLinesLocked = parcel.attendance !== 'pending' || readOnly;
  const answers = describeAnswers(definition, { answers: parcel.answers }, reasons.sources);
  const preferences =
    answers.kind === 'answers' ? answers.lines.filter((line) => line.isPreference) : [];
  const changedLines = changedDraftLines(savedLines, draftLines);
  const isDirty = changedLines.length > 0;
  const informationHeadingId = useId();
  const information = composeInformationForPickers(
    parcel,
    form.kind === 'ready' ? form.definition : null,
    reasons.sources,
  );

  useEffect(() => {
    onDirtyChange(isDirty);
    return () => {
      onDirtyChange(false);
    };
  }, [isDirty, onDirtyChange]);

  if (form.kind === 'pending') {
    return (
      <section className={styles.parcelPanel}>
        <Spinner label="Loading the referral form…" />
      </section>
    );
  }
  if (form.kind === 'error') {
    return (
      <section className={styles.parcelPanel}>
        <ErrorNotice
          error={form.error}
          onRetry={() => {
            void form.refetch();
          }}
        />
      </section>
    );
  }

  /** Puts the draft back to what was last saved, so leaving without saving really does. */
  const discardDraft = () => {
    setDraftLines(savedLines);
  };

  const save = (afterSave?: () => void) => {
    if (!isDirty) {
      afterSave?.();
      return;
    }
    saveLines.mutate(
      {
        parcelId: parcel.id,
        lines: changedLines,
      },
      {
        onSuccess: () => {
          setSavedLines(draftLines);
          afterSave?.();
        },
      },
    );
  };
  const draftLineIds = new Set(draftLines.map((line) => line.stockItemId));
  const displayedStockItems = (stockItems.data ?? []).filter(
    (item) => draftLineIds.has(item.id) || (item.isActive && showUnselectedStockItems),
  );
  const needsAttention = draftLines.some((line) => line.quantity === -1);
  const householdComposition = householdCompositionForDisplay(parcel.answers);

  return (
    <section className={styles.parcelPanel}>
      {householdComposition !== null && (
        <div className={styles.householdComposition}>
          <HouseholdCompositionGrid
            ageBands={householdComposition.ageBands}
            composition={householdComposition.composition}
          />
        </div>
      )}
      {/* Above the pickers' information rather than below it: `screenDetails.md`
          asks for the review button "at the top", and a team lead working down a
          hall reaches for Save and Mark as checked on every household. */}
      {/* Both controls are absent on a finished session rather than disabled.
          Nothing here can become dirty once the inputs are locked, so a Save
          button would sit permanently greyed out saying only that something is
          wrong. */}
      {!readOnly && (
        <div className={styles.reviewAction}>
          <button
            className={styles.reviewButton}
            disabled={!isDirty || saveLines.isPending || review.isPending}
            onClick={() => {
              save();
            }}
            type="button"
          >
            {saveLines.isPending ? 'Saving…' : 'Save pick list'}
          </button>
          {parcel.reviewedAt === null && (
            <button
              className={styles.reviewButton}
              disabled={saveLines.isPending || review.isPending || needsAttention}
              onClick={() => {
                save(() => {
                  review.mutate({ parcelId: parcel.id, sessionId });
                });
              }}
              type="button"
            >
              {review.isPending ? 'Marking checked…' : 'Mark as checked'}
            </button>
          )}
          {needsAttention && (
            <p role="alert">
              Set a quantity for every item marked “Needs attention” before reviewing.
            </p>
          )}
        </div>
      )}
      {/* Read-only, and composed afresh rather than stored: the pick list admin
          notes, the answers the form marks for pickers, and any No longer
          stocked note — `composeInformationForPickers`. The same block the
          printed sheet carries, so the team lead sees what the picker will. */}
      {/* A failed lookup is said, never composed around: an answer missing
          from this block would read as a complete one, and the printed sheet
          refuses to print in the same state. */}
      {reasons.isPending ? (
        <Spinner label="Loading the information for pickers…" />
      ) : reasons.isError ? (
        <ErrorNotice error={reasons.error} onRetry={() => void reasons.refetch()} />
      ) : form.kind === 'unknown' && parcel.formId !== null ? (
        /* Never in practice — the contract says so — but if it happens the
           marked answers cannot be found, and a block missing an allergy
           must not read as a complete one. */
        <p role="alert">
          The referral form this household answered could not be found, so the information for
          pickers is incomplete. Check the referral before this parcel is picked.
        </p>
      ) : (
        information !== null && (
          <section aria-labelledby={informationHeadingId} className={styles.pickListInformation}>
            <h2 id={informationHeadingId}>Information for pickers</h2>
            <p>{information}</p>
          </section>
        )
      )}
      <div className={styles.editorColumns}>
        <section className={styles.editorPane}>
          <h2 className={styles.visuallyHidden}>Pick list</h2>
          <label className={styles.unselectedItemsToggle}>
            <input
              checked={showUnselectedStockItems}
              onChange={(event) => {
                setShowUnselectedStockItems(event.target.checked);
              }}
              type="checkbox"
            />
            Show unselected Stock items
          </label>
          {stockItems.isPending ? (
            <Spinner label="Loading stock items…" />
          ) : stockItems.isError ? (
            <ErrorNotice error={stockItems.error} onRetry={() => void stockItems.refetch()} />
          ) : (
            <ul className={styles.itemList}>
              {displayedStockItems.map((item) => {
                const line = draftLines.find((candidate) => candidate.stockItemId === item.id);
                return (
                  <li key={item.id}>
                    <LineEditor
                      item={item}
                      line={line}
                      locked={parcelLinesLocked}
                      onChange={(quantity) => {
                        setDraftLines((lines) => {
                          const current = lines.find(
                            (candidate) => candidate.stockItemId === item.id,
                          );
                          if (quantity === null)
                            return lines.filter((candidate) => candidate.stockItemId !== item.id);
                          if (current === undefined)
                            return [
                              ...lines,
                              {
                                stockItemId: item.id,
                                name: item.name,
                                shelfNumber: item.shelfNumber,
                                quantity,
                              },
                            ];
                          return lines.map((candidate) =>
                            candidate.stockItemId === item.id
                              ? { ...candidate, quantity }
                              : candidate,
                          );
                        });
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          {/* Only while the dialog is closed — it renders the same error itself,
              and two live regions announcing one failure is one too many. */}
          {pendingAction === null && saveLines.error !== null && (
            <ErrorNotice error={saveLines.error} />
          )}
        </section>
        <section className={styles.editorPane}>
          <h2 className={styles.paneHeading}>Preferences</h2>
          {/* Only reachable while a preference chooses from the reason lookup:
              the answers are ids until it arrives. */}
          {reasons.isPending ? (
            <Spinner label="Loading the answers…" />
          ) : preferences.length === 0 ? (
            <p>No food preferences were given.</p>
          ) : (
            <table className={styles.preferencesTable}>
              <thead>
                <tr>
                  <th scope="col">Preference</th>
                  <th scope="col">Answer</th>
                </tr>
              </thead>
              <tbody>
                {preferences.map((line) => (
                  <tr key={line.key}>
                    <th scope="row">{line.key}</th>
                    <td>{line.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
      {pendingAction !== null && (
        /*
         * Three answers, because the question has three. `screenDetails.md` asks
         * that leaving with unsaved work "asks whether to save first", and a
         * dialog offering only Save and Cancel cannot take no for an answer:
         * somebody who has typed a quantity onto the wrong household is left
         * with no way off the screen except to save it.
         *
         * The save error is rendered here rather than only in the editor pane
         * behind the dialog, where a modal makes it unreadable at exactly the
         * moment it matters.
         */
        <ConfirmDialog
          busy={saveLines.isPending}
          cancelLabel="Stay on this pick list"
          confirmLabel="Save changes"
          onCancel={onPendingActionHandled}
          onConfirm={() => {
            save(() => {
              onPendingActionHandled();
              pendingAction();
            });
          }}
          secondary={{
            label: 'Discard changes',
            onClick: () => {
              discardDraft();
              onPendingActionHandled();
              pendingAction();
            },
          }}
          title="Save pick list changes?"
        >
          <p>Your pick-list changes have not been saved.</p>
          {saveLines.error !== null && <ErrorNotice error={saveLines.error} />}
        </ConfirmDialog>
      )}
    </section>
  );
}

function LineEditor({
  item,
  line,
  locked,
  onChange,
}: {
  item: StockItem;
  line: DraftLine | undefined;
  locked: boolean;
  onChange: (quantity: number | null) => void;
}) {
  return (
    <label>
      <span className={styles.itemName}>
        {item.name}
        {!item.isActive && ' (retired)'}
      </span>
      {item.description !== null && (
        <span className={styles.itemDescription}>{item.description}</span>
      )}{' '}
      {line?.quantity === -1 && (
        <strong>Needs attention — choose a quantity or remove this item.</strong>
      )}
      <input
        disabled={locked}
        min="0"
        onChange={(event) => {
          if (event.target.value === '') {
            onChange(null);
            return;
          }
          const parsed = Number(event.target.value);
          if (Number.isInteger(parsed) && parsed >= 0) onChange(parsed === 0 ? null : parsed);
        }}
        type="number"
        value={line?.quantity === -1 ? '' : (line?.quantity ?? '')}
      />
    </label>
  );
}

type DraftLine = Pick<Parcel['lines'][number], 'stockItemId' | 'name' | 'shelfNumber' | 'quantity'>;

function toDraftLines(lines: readonly Parcel['lines'][number][]): DraftLine[] {
  return lines.map(({ stockItemId, name, shelfNumber, quantity }) => ({
    stockItemId,
    name,
    shelfNumber,
    quantity,
  }));
}

function changedDraftLines(
  savedLines: readonly DraftLine[],
  draftLines: readonly DraftLine[],
): { stockItemId: string; quantity: number }[] {
  const saved = new Map(savedLines.map((line) => [line.stockItemId, line.quantity]));
  const draft = new Map(draftLines.map((line) => [line.stockItemId, line.quantity]));
  return [...new Set([...saved.keys(), ...draft.keys()])].flatMap((stockItemId) => {
    const was = saved.get(stockItemId) ?? 0;
    const now = draft.get(stockItemId) ?? 0;
    return was === now ? [] : [{ stockItemId, quantity: now }];
  });
}
