// Which WhatsApp number to use for a contact, and why a contact cannot get a WhatsApp message.
//
// Contacts came from an Indian school sheet where numbers were written many ways ("098xxxxxxx", "+91 98xxx xxxxx",
// "0091-98...", landlines with STD codes). The import stored them as +country-code numbers where it could, but a
// stored number is not always a mobile: an Indian landline such as +91 11 2345 6789 is a valid phone number and
// still cannot receive WhatsApp. This file turns whatever is stored into one WhatsApp number (E.164, like
// +919876543210) or a plain reason, so a send can show exactly who will and will not get a message.

export type WaSkipReason = 'no_number' | 'landline' | 'invalid_number' | 'same_number' | 'opted_out' | 'not_on_whatsapp';

export const WA_SKIP_LABELS: Record<WaSkipReason, string> = {
  no_number: 'No phone number',
  landline: 'Only a landline number (WhatsApp needs a mobile)',
  invalid_number: 'Phone number looks wrong',
  same_number: 'Same number as another contact in this send',
  opted_out: 'Said no to WhatsApp messages',
  not_on_whatsapp: 'Number is not on WhatsApp',
};

const INDIA_MOBILE = /^\+91[6-9]\d{9}$/;
const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Cleans one written phone number into E.164, assuming India when no country code is given.
 * Returns null when it cannot be read as a phone number at all.
 */
export function toE164(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s) return null;
  // Drop an extension ("ext 23", "x23") and everything that is only formatting.
  s = s.replace(/\s*(?:ext\.?|extn\.?|x)\s*\d+$/i, '');
  s = s.replace(/[\s\-().\/]/g, '');
  if (/^00[1-9]/.test(s)) s = `+${s.slice(2)}`;
  if (!/^\+?\d+$/.test(s)) return null;
  if (s.startsWith('+')) {
    // "+91 0 98765 43210": a trunk zero written after the country code.
    if (/^\+910\d{10}$/.test(s)) s = `+91${s.slice(4)}`;
  } else if (/^\d{10}$/.test(s)) s = `+91${s}`;
  else if (/^0\d{10}$/.test(s)) s = `+91${s.slice(1)}`;
  else if (/^91\d{10}$/.test(s)) s = `+${s}`;
  else if (/^910\d{10}$/.test(s)) s = `+91${s.slice(3)}`;
  else return null;
  return E164.test(s) ? s : null;
}

/** Whether a cleaned number can be on WhatsApp: Indian numbers must be mobiles (start 6, 7, 8 or 9). */
export function waKind(e164: string): 'ok' | 'landline' {
  if (e164.startsWith('+91')) return INDIA_MOBILE.test(e164) ? 'ok' : 'landline';
  return 'ok';
}

export interface WaContactNumbers { mobile?: string | null; phone?: string | null; whatsappConsent?: string | null }
export type WaPick = { ok: true; number: string; from: 'mobile' | 'phone' } | { ok: false; reason: WaSkipReason };

/** The number to message for one contact: the mobile first, then the phone, skipping landlines. */
export function pickWhatsAppNumber(c: WaContactNumbers): WaPick {
  if (c.whatsappConsent === 'opted_out') return { ok: false, reason: 'opted_out' };
  let sawLandline = false;
  let sawInvalid = false;
  for (const from of ['mobile', 'phone'] as const) {
    const raw = c[from];
    if (raw == null || String(raw).trim() === '') continue;
    const e = toE164(raw);
    if (!e) { sawInvalid = true; continue; }
    if (waKind(e) === 'landline') { sawLandline = true; continue; }
    return { ok: true, number: e, from };
  }
  if (sawLandline) return { ok: false, reason: 'landline' };
  if (sawInvalid) return { ok: false, reason: 'invalid_number' };
  return { ok: false, reason: 'no_number' };
}

export interface WaPlanRow<T> { contact: T; number: string | null; reason: WaSkipReason | null; sharedWith?: number }
export interface WaPlan<T> {
  rows: WaPlanRow<T>[];
  /** Messages that will go out: one per distinct number. */
  sendCount: number;
  skipped: Record<WaSkipReason, number>;
}

/**
 * Works out a whole send: one message per number, so contacts sharing a school office mobile get one between them
 * (the first contact in the list keeps it). Numbers in `blocked` (said stop, or not on WhatsApp) are left out. Every contact appears in rows, with a number or a reason, so the counts
 * shown before sending add up to the number selected.
 */
export function planWhatsAppSend<T extends WaContactNumbers>(list: T[], blocked: Map<string, 'opted_out' | 'not_on_whatsapp'> = new Map()): WaPlan<T> {
  const skipped: Record<WaSkipReason, number> = { no_number: 0, landline: 0, invalid_number: 0, same_number: 0, opted_out: 0, not_on_whatsapp: 0 };
  const first = new Map<string, WaPlanRow<T>>();
  const rows: WaPlanRow<T>[] = [];
  for (const contact of list) {
    const p = pickWhatsAppNumber(contact);
    if (!p.ok) { skipped[p.reason]++; rows.push({ contact, number: null, reason: p.reason }); continue; }
    const block = blocked.get(p.number);
    if (block) { skipped[block]++; rows.push({ contact, number: p.number, reason: block }); continue; }
    const owner = first.get(p.number);
    if (owner) {
      owner.sharedWith = (owner.sharedWith ?? 0) + 1;
      skipped.same_number++;
      rows.push({ contact, number: p.number, reason: 'same_number' });
      continue;
    }
    const row: WaPlanRow<T> = { contact, number: p.number, reason: null };
    first.set(p.number, row);
    rows.push(row);
  }
  return { rows, sendCount: first.size, skipped };
}

/**
 * A click-to-chat link that opens WhatsApp (app or web) with the text typed in, for a person to read and send
 * themselves. Nothing is sent by the link.
 */
export function waMeLink(e164: string, text: string): string {
  return `https://wa.me/${e164.replace(/^\+/, '')}?text=${encodeURIComponent(text)}`;
}
