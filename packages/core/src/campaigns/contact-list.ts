/** What one row of a saved contact list is worth today. Pure. */
export type ContactListRowState = 'ACTIVE' | 'BOUNCED' | 'STOPPED' | 'SKIPPED';

export interface ContactListRowInput {
  readonly skipReason: string | null;
  readonly hasContact: boolean;
  /** Reason of the SuppressionList entry of the email address itself, if any. */
  readonly emailSuppression: string | null;
  /** The contact is on the SuppressionList in any way (email, phone, domain). */
  readonly isSuppressed: boolean;
}

/** An address that bounced for good is on the SuppressionList as INVALID, whichever campaign found out. */
export function contactListRowState(row: ContactListRowInput): { state: ContactListRowState; reason: string | null } {
  if (row.skipReason && row.skipReason !== 'SUPPRESSED') return { state: 'SKIPPED', reason: row.skipReason };
  if (row.emailSuppression === 'INVALID') return { state: 'BOUNCED', reason: null };
  if (row.isSuppressed || row.skipReason === 'SUPPRESSED') return { state: 'STOPPED', reason: row.emailSuppression ?? 'SUPPRESSED' };
  if (!row.hasContact) return { state: 'SKIPPED', reason: 'CONTACT_DELETED' };
  return { state: 'ACTIVE', reason: null };
}
