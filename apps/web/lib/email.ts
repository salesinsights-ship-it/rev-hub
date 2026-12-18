// Shapes the email screens share with the API.
export interface EmailTemplate {
  attachmentCount: number;
  attachments?: { filename: string; contentType: string; base64: string }[];
  id: string; name: string; subject: string; body: string; createdBy: string; createdByName: string | null; updatedByName: string | null;
  createdAt: string; updatedAt: string; can: { edit: boolean; delete: boolean };
}
export interface MergeField { key: string; label: string; example: string }
export interface RenderedEmail { subject: string; text: string; html: string; emptyFields: string[]; contactName: string | null }

/** Manager and Read Only roles can use templates but not write them (same rule as logging activities). */
export const canWriteTemplates = (role: string | null | undefined) => !!role && !['Read Only', 'Manager'].includes(role);

export interface EmailAccount {
  id: string; email: string; displayName: string; dailyLimit: number; status: 'needs_setup' | 'active' | 'error' | 'paused'; lastError: string | null;
  hasPassword: boolean; sentLast24h: number; queued: number; repliesCheckedAt: string | null; createdAt: string;
}
export type SkipReason = 'no_email' | 'invalid_email' | 'same_address' | 'unsubscribed' | 'bounced' | 'disqualified';
export interface BatchSummary {
  selected: number; willSend: number; skipped: Record<SkipReason, number>; fromOtherEmails: number; hasOtherEmailsField: boolean;
  sample: { contactId: string; name: string; email: string | null; status: 'queued' | 'skipped'; reason: SkipReason | null }[];
}
export interface BatchCounts { queued: number; sending: number; sent: number; failed: number; skipped: number; cancelled: number; replied: number }
export interface Batch {
  id: string; status: 'draft' | 'sending' | 'done' | 'cancelled'; createdAt: string; startedAt: string | null; finishedAt: string | null; selected: number;
  subject: string | null; createdByName: string | null; templateName: string | null; account: { id: string; email: string; displayName: string } | null;
  counts: BatchCounts; mine: boolean; canCancel: boolean;
}
export interface Recipient { contactId: string; name: string; email: string | null; status: string; reason: SkipReason | null; error: string | null; sentAt: string | null; repliedAt: string | null }

export const SKIP_LABEL: Record<SkipReason, string> = {
  no_email: 'No email address', invalid_email: 'Email address looks wrong', same_address: 'Same address as another contact',
  unsubscribed: 'Unsubscribed', bounced: 'An earlier email bounced', disqualified: 'Contact is disqualified',
};
export const STATUS_LABEL: Record<string, string> = {
  queued: 'Waiting', sending: 'Sending', sent: 'Sent', failed: 'Not sent', skipped: 'Left out', cancelled: 'Stopped', selected: 'Selected',
};
export const n = (v: number) => v.toLocaleString('en-IN');
export const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
