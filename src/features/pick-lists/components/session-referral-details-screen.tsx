import { useParams } from 'react-router';
import { ErrorNotice } from '../../../components/error-notice';
import { PageHeader } from '../../../components/page-header';
import { Spinner } from '../../../components/spinner';
import { formatSessionDate } from '../../../lib/london-time';
import { isDeliveryAnswer, isReferrerCollectAnswer } from '../collection-method.logic';
import { useSessionReferralDetails } from '../queries';
import { byPickNumber, voucherInstructionLabel } from '../run-session.logic';
import styles from './session-referral-details-screen.module.css';

function householdName(firstName: string | null, surname: string | null): string {
  return [firstName, surname].filter(Boolean).join(' ') || 'Unknown';
}

/**
 * The Run sheet: the session's contact list, plus the picker note, the
 * Christmas-voucher instruction and its own `Del?`/`Ref?` markers — but not
 * the Client List's `First?` marker, which belongs to that screen's review
 * of who is new rather than to a contact list. All come with the referral,
 * so a household nobody has picked for yet has them too.
 * `screenDetails.md`, "#Session processing".
 */
export function SessionReferralDetailsScreen() {
  const { sessionId = '' } = useParams();
  const details = useSessionReferralDetails(sessionId);
  if (details.isPending)
    return (
      <div className={styles.page}>
        <div className={styles.headerCard}>
          <PageHeader title="Run sheet" />
        </div>
        <Spinner label="Loading the run sheet…" />
      </div>
    );
  if (details.isError)
    return (
      <div className={styles.page}>
        <div className={styles.headerCard}>
          <PageHeader title="Run sheet" />
        </div>
        <ErrorNotice
          error={details.error}
          onRetry={() => {
            void details.refetch();
          }}
        />
      </div>
    );
  const { data } = details;
  // The same test the Client List uses: the server gives every household in an
  // in-range session an instruction, without sending a team lead the dates.
  const voucherSchemeApplies = data.referrals.some(
    (referral) => referral.voucherInstruction !== null,
  );
  return (
    <div className={styles.page}>
      <div className={styles.headerCard}>
        <PageHeader title="Run sheet" />
      </div>
      <section aria-label="Run sheet" className={styles.detailsCard}>
        <p>
          {formatSessionDate(data.sessionDate)}, {data.startTime}
        </p>
        <button
          type="button"
          onClick={() => {
            window.print();
          }}
        >
          Print run sheet
        </button>
        {/* Focusable, because a table that scrolls sideways on a phone is
            unreachable by keyboard otherwise — the same wrapper the session lists
            use. */}
        <div
          aria-label="Run sheet table"
          role="region"
          className={styles.tableWrap}
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The scrollable table needs a keyboard focus target.
          tabIndex={0}
        >
          <table className={styles.table}>
            <caption>Run sheet for every household on this session</caption>
            {/* The printed widths live on the columns rather than on the header
              cells, so a column keeps its share of the page whether or not its
              heading is the widest thing in it. See the stylesheet: without
              `table-layout: fixed` and these, one long address pushes the
              referrer's phone number off the edge of the paper. */}
            <colgroup>
              <col className={styles.pickNumber} />
              <col className={styles.client} />
              <col className={styles.model} />
              <col className={styles.address} />
              <col className={styles.postcode} />
              <col className={styles.phone} />
              <col className={styles.referrer} />
              <col className={styles.referrerPhone} />
              <col className={styles.delivery} />
              <col className={styles.referrerFlag} />
              {voucherSchemeApplies && <col className={styles.voucher} />}
            </colgroup>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Client</th>
                <th scope="col">Model</th>
                <th scope="col">Address</th>
                <th scope="col">P-Code</th>
                <th scope="col">Phone</th>
                <th scope="col">Referrer</th>
                <th scope="col">Ref Phone</th>
                <th scope="col">Del?</th>
                <th scope="col">Ref?</th>
                {voucherSchemeApplies && <th scope="col">Voucher</th>}
              </tr>
            </thead>
            {byPickNumber(data.referrals).map((referral) => {
              return (
                <tbody className={styles.household} key={referral.referralId}>
                  <tr>
                    <td>
                      {referral.pickNumber === null ? (
                        <span aria-label="No pick number assigned">—</span>
                      ) : (
                        `#${String(referral.pickNumber)}`
                      )}
                    </td>
                    <th scope="row">
                      {householdName(referral.refereeFirstName, referral.refereeSurname)}
                    </th>
                    <td>{referral.modelParcelName ?? '—'}</td>
                    <td>{referral.refereeAddress ?? '—'}</td>
                    <td>{referral.refereePostcode ?? '—'}</td>
                    <td>{referral.refereePhone ?? '—'}</td>
                    <td>{referral.referrerName ?? '—'}</td>
                    <td>{referral.referrerPhone ?? '—'}</td>
                    <td>
                      {isDeliveryAnswer(referral) ? <span aria-label="Delivery">✓</span> : ''}
                    </td>
                    <td>
                      {isReferrerCollectAnswer(referral) ? (
                        <span aria-label="Referrer">✓</span>
                      ) : (
                        ''
                      )}
                    </td>
                    {voucherSchemeApplies && (
                      <td>
                        {referral.voucherInstruction === null
                          ? ''
                          : voucherInstructionLabel(referral.voucherInstruction)}
                      </td>
                    )}
                  </tr>
                  {Boolean(referral.picklistAdmin?.trim()) && (
                    <tr className={styles.picklistAdminRow}>
                      <td
                        aria-label={`Pick list notes for ${
                          referral.pickNumber === null
                            ? 'no pick number'
                            : `pick #${String(referral.pickNumber)}`
                        }, ${householdName(referral.refereeFirstName, referral.refereeSurname)}: ${referral.picklistAdmin ?? ''}`}
                        colSpan={voucherSchemeApplies ? 11 : 10}
                      >
                        {referral.picklistAdmin}
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
      </section>
    </div>
  );
}
