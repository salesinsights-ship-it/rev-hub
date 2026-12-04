// Shapes the WhatsApp screens share with the API.
export type WaSkipReason = 'no_number' | 'landline' | 'invalid_number' | 'same_number' | 'opted_out' | 'not_on_whatsapp';
export const WA_SKIP_LABEL: Record<WaSkipReason, string> = {
  no_number: 'No phone number', landline: 'Only a landline (WhatsApp needs a mobile)', invalid_number: 'Phone number looks wrong',
  same_number: 'Same mobile as another contact', opted_out: 'Said no to WhatsApp messages', not_on_whatsapp: 'Number is not on WhatsApp',
};
export interface WaSender {
  id: string; kind: 'phone' | 'cloud_api'; label: string; phone: string; dailyLimit: number; status: 'needs_setup' | 'active' | 'error' | 'paused'; lastError: string | null;
  phoneNumberId: string | null; wabaId: string | null; hasToken: boolean; sentLast24h: number; queued: number;
  createdBy: string; createdByName: string | null; createdAt: string; can: { edit: boolean };
}
export interface WaSummary {
  selected: number; willSend: number; skipped: Record<WaSkipReason, number>;
  sample: { contactId: string; name: string; phone: string | null; status: 'queued' | 'skipped'; reason: WaSkipReason | null }[];
}
export interface WaCounts { queued: number; opened: number; sending: number; sent: number; failed: number; skipped: number; cancelled: number; replied: number }
export interface WaBatch {
  id: string; status: 'draft' | 'sending' | 'done' | 'cancelled'; createdAt: string; startedAt: string | null; finishedAt: string | null; selected: number; body: string | null;
  createdByName: string | null; templateName: string | null; sender: { id: string; kind: 'phone' | 'cloud_api'; label: string; phone: string; dailyLimit: number } | null;
  counts: WaCounts; mine: boolean; canCancel: boolean;
}
export interface WaNext {
  done: boolean; left: number; roomToday: number; dailyLimit: number;
  item: null | { id: string; contactId: string; name: string; designation: string | null; school: string | null; phone: string; text: string; link: string; opened: boolean; emptyFields: string[] };
}
export interface WaRecipient { contactId: string; name: string; phone: string | null; status: string; reason: WaSkipReason | null; error: string | null; sentAt: string | null; repliedAt: string | null; delivery: string | null }
export const WA_STATUS_LABEL: Record<string, string> = {
  queued: 'Waiting', opened: 'WhatsApp opened', sending: 'Sending', sent: 'Sent', failed: 'Not sent', skipped: 'Left out', cancelled: 'Skipped', selected: 'Selected',
};
/** +919876543210 -> +91 98765 43210 */
export const prettyPhone = (e: string | null | undefined) => (!e ? '' : /^\+91\d{10}$/.test(e) ? `+91 ${e.slice(3, 8)} ${e.slice(8)}` : e);
