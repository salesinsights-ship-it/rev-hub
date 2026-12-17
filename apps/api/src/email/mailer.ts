// Talking to the mailbox: sending over Gmail's SMTP server and reading new mail over IMAP, signed in with a Google
// app password. Kept behind an interface so tests use a stand-in and nothing in tests reaches Google.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';

export interface MailboxLogin { email: string; password: string }
export interface OutgoingEmail {
  attachments?: { filename: string; contentType: string; content: Buffer }[];
  from: { name: string; address: string }; to: string; subject: string; text: string; html: string;
  messageId: string; headers: Record<string, string>;
}
/** The headers of a new message in the inbox, before its body is read. */
export interface InboxHeaders {
  uid: number; messageId: string | null; inReplyTo: string[]; from: string; fromName: string | null; to: string[]; subject: string; date: Date;
  failedRecipients: string[]; autoSubmitted: boolean;
}
export interface InboxMessage extends InboxHeaders { text: string }
export interface InboxPosition { uidValidity: number; lastUid: number }

export interface Mailer {
  /** Signs in to both SMTP and IMAP; throws a plain-language error if either fails. */
  verify(login: MailboxLogin): Promise<void>;
  send(login: MailboxLogin, email: OutgoingEmail): Promise<void>;
  /**
   * Reads messages that arrived after `pos` (or, the first time, since `since`). `want` decides from the headers
   * whether the body is needed; `handle` gets each wanted message. Returns the new position.
   */
  readInbox(login: MailboxLogin, pos: InboxPosition | null, since: Date, want: (h: InboxHeaders) => Promise<boolean>, handle: (m: InboxMessage) => Promise<void>, max?: number): Promise<InboxPosition>;
}

const ids = (v: unknown): string[] => String(v ?? '').match(/<[^<>\s]+>/g) ?? [];

/** Turns Google's answers into something a non-technical admin can act on. */
export function explainMailError(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/Application-specific password required|InvalidSecondFactor/i.test(msg)) return 'Google needs an app password for this address, not the normal password. See the steps on this page.';
  if (/Username and Password not accepted|AUTHENTICATIONFAILED|Invalid credentials|535/i.test(msg)) return 'Google did not accept the address and app password. Check both, or create a new app password.';
  if (/Daily user sending limit|limit exceeded|550[ -]5\.4\.5/i.test(msg)) return 'Google says this mailbox has reached its daily sending limit. Sending carries on automatically after 24 hours.';
  if (/IMAP access is disabled|not enabled for IMAP/i.test(msg)) return 'IMAP is switched off for this mailbox. In Gmail settings, under "Forwarding and POP/IMAP", turn IMAP on (or ask the Google admin to allow it).';
  if (/ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket/i.test(msg)) return `Could not reach Google's mail server (${msg.slice(0, 120)}). It will be tried again.`;
  return msg.slice(0, 300);
}

/** True when trying again later might work (network trouble, Google busy, daily limit), false when the address is refused. */
export function isRetryable(e: unknown): boolean {
  const err = e as { responseCode?: number; code?: string; message?: string };
  if (err?.responseCode && err.responseCode >= 500 && err.responseCode < 600) return /5\.4\.5|limit|try again/i.test(err.message ?? '');
  return true;
}

/** Cuts the quoted earlier email off a reply, so the timeline shows what the person wrote. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^On .{4,200}(wrote|écrit):\s*$/.test(l) || (/^On .{4,200}$/.test(l) && /wrote:\s*$/.test(lines[i + 1] ?? ''))) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/i.test(l) || /^From: .+/.test(l) && /^(Sent|Date): /.test(lines[i + 1] ?? '')) break;
    if (/^>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export class GmailMailer implements Mailer {
  private smtp(login: MailboxLogin) {
    return nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: login.email, pass: login.password }, connectionTimeout: 15_000, socketTimeout: 30_000 });
  }

  private imap(login: MailboxLogin) {
    return new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: login.email, pass: login.password }, logger: false, socketTimeout: 60_000 });
  }

  async verify(login: MailboxLogin) {
    const s = this.smtp(login);
    try { await s.verify(); } catch (e) { throw new Error(`Sending: ${explainMailError(e)}`); } finally { s.close(); }
    const c = this.imap(login);
    try { await c.connect(); await c.mailboxOpen('INBOX', { readOnly: true }); } catch (e) { throw new Error(`Reading replies: ${explainMailError(e)}`); } finally { await c.logout().catch(() => {}); }
  }

  async send(login: MailboxLogin, m: OutgoingEmail) {
    const s = this.smtp(login);
    try {
      await s.sendMail({ attachments: m.attachments, from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html, messageId: m.messageId, headers: m.headers });
    } finally { s.close(); }
  }

  async readInbox(login: MailboxLogin, pos: InboxPosition | null, since: Date, want: (h: InboxHeaders) => Promise<boolean>, handle: (m: InboxMessage) => Promise<void>, max = 300): Promise<InboxPosition> {
    const c = this.imap(login);
    await c.connect();
    try {
      const box = await c.mailboxOpen('INBOX', { readOnly: true });
      const validity = Number(box.uidValidity);
      const fresh = !pos || pos.uidValidity !== validity;
      const uids = fresh ? ((await c.search({ since }, { uid: true })) || []) : ((await c.search({ uid: `${pos.lastUid + 1}:*` }, { uid: true })) || []);
      // IMAP's "N:*" always returns the newest message, even when it is older than N.
      const list = uids.filter((u) => fresh || u > pos!.lastUid).sort((a, b) => a - b).slice(0, max);
      let last = fresh ? 0 : pos!.lastUid;
      for (const uid of list) {
        const msg = await c.fetchOne(String(uid), { uid: true, envelope: true, headers: ['in-reply-to', 'references', 'x-failed-recipients', 'auto-submitted'] }, { uid: true });
        last = Math.max(last, uid);
        if (!msg || !msg.envelope) continue;
        const raw = msg.headers ? msg.headers.toString('utf8') : '';
        const header = (name: string) => (raw.match(new RegExp(`^${name}:([^\\n]*(?:\\n[ \\t][^\\n]*)*)`, 'im'))?.[1] ?? '').replace(/\r?\n[ \t]+/g, ' ').trim();
        const env = msg.envelope;
        const h: InboxHeaders = {
          uid, messageId: env.messageId ?? null, inReplyTo: [...ids(env.inReplyTo), ...ids(header('references'))],
          from: env.from?.[0]?.address ?? '', fromName: env.from?.[0]?.name || null, to: (env.to ?? []).map((a) => a.address ?? '').filter(Boolean),
          subject: env.subject ?? '', date: env.date ? new Date(env.date) : new Date(),
          failedRecipients: header('x-failed-recipients').split(/[\s,]+/).filter(Boolean), autoSubmitted: /auto-(replied|generated)/i.test(header('auto-submitted')),
        };
        if (!(await want(h))) continue;
        const full = await c.fetchOne(String(uid), { uid: true, source: { maxLength: 512 * 1024 } }, { uid: true });
        let text = '';
        if (full && full.source) {
          const parsed = await simpleParser(full.source);
          text = parsed.text ?? (parsed.html ? String(parsed.html).replace(/<[^>]+>/g, ' ') : '');
        }
        await handle({ ...h, text });
      }
      // The first time, start after the newest message seen so far.
      if (fresh) last = Math.max(last, Number(box.uidNext) - 1);
      return { uidValidity: validity, lastUid: last };
    } finally {
      await c.logout().catch(() => {});
    }
  }
}

/**
 * For trying the screens on a development computer without a real mailbox (EMAIL_DEV_MAILER=1, never in production):
 * any app password except "wrong" works, emails are written to the log instead of being sent, and the inbox is empty.
 */
export class DevMailer implements Mailer {
  async verify(login: MailboxLogin) { if (login.password === 'wrong') throw new Error('Sending: Google did not accept the address and app password.'); }
  async send(_login: MailboxLogin, m: OutgoingEmail) { console.log(`[dev mailer] would send "${m.subject}" to ${m.to}`); }
  async readInbox(_l: MailboxLogin, pos: InboxPosition | null): Promise<InboxPosition> { return pos ?? { uidValidity: 1, lastUid: 0 }; }
}
