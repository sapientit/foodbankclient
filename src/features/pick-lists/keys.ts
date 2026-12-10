/** Query keys for the operational session workflow. */
export const pickListKeys = {
  all: ['pick-lists'] as const,
  session: (sessionId: string) => [...pickListKeys.all, 'session', sessionId] as const,
  print: (pickListId: string) => [...pickListKeys.all, 'print', pickListId] as const,
  listener: (sessionId: string) => [...pickListKeys.all, 'listener', sessionId] as const,
  referralDetails: (sessionId: string) =>
    [...pickListKeys.session(sessionId), 'referral-details'] as const,
  modelSummary: (sessionId: string) =>
    [...pickListKeys.session(sessionId), 'model-summary'] as const,
  /**
   * Under this root deliberately: the requirement is the session's parcel lines
   * added up, so every mutation that already invalidates `pickListKeys.all` —
   * a saved quantity, a review, an attendance outcome — has to move this figure
   * too. A key of its own outside the root is a stock check still quoting the
   * quantity somebody has just changed.
   */
  stockRequirement: (sessionId: string) =>
    [...pickListKeys.all, 'stock-requirement', sessionId] as const,
  stockRequirementSummary: (upTo: string) =>
    [...pickListKeys.all, 'stock-requirement-summary', upTo] as const,
  /**
   * Every text-message query, as one prefix. Reading, replying to or sending a
   * text changes message counts and threads, never a parcel — so an SMS
   * mutation invalidates this rather than `all`, which would re-read the whole
   * session's pick list (every parcel and every line) for nothing.
   */
  sms: () => [...pickListKeys.all, 'sms'] as const,
  smsSummary: (sessionId: string) => [...pickListKeys.sms(), 'summary', sessionId] as const,
  smsThread: (referralId: string) => [...pickListKeys.sms(), 'thread', referralId] as const,
  smsInbox: () => [...pickListKeys.sms(), 'inbox'] as const,
  smsAttentionSummary: () => [...pickListKeys.sms(), 'attention-summary'] as const,
  /**
   * The referral-id set the Client List last reconciled a session for — ids
   * only, in memory, gone with the `queryClient.clear()` every sign-out does.
   * Kept in the cache rather than a component ref so that coming back to the
   * Clients tab from another of the session's tabs does not `POST` and re-read
   * the pick list again (`screenDetails.md`, "Session processing").
   */
  reconciledReferrals: () => [...pickListKeys.all, 'reconciled-referrals'] as const,
  reconciledReferralsFor: (sessionId: string) =>
    [...pickListKeys.reconciledReferrals(), sessionId] as const,
};
