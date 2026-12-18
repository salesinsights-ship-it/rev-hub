// Sends the email queue and picks up replies, without a separate worker (Vercel has none):
// - after "Send", the send screen asks for more to be sent every few seconds while it is open;
// - after any change made in the CRM, a short pass runs once the reply has gone (waitUntil);
// - the daily scheduled call (Vercel Cron) runs a long pass, so a big send carries on day by day within each
//   mailbox's daily limit even when nobody has the CRM open.
// Replies are checked when someone opens a contact or the Sent emails page (at most every 2 minutes per mailbox),
// on the button "Check for replies", and in the daily pass.
import { createHmac } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { waitUntil } from '@vercel/functions';
import { eq } from 'drizzle-orm';
import {
  TenantDb, activeEmailAccounts, claimEmails, claimReplyCheck, finishEmailBatches, hasSendableEmails, incomingMatches, loadEmailAccount,
  markEmailFailed, markEmailSent, mergeContextFor, recordBounce, recordIncomingEmail, recoverStaleEmails, renderEmail, saveImapPosition,
  schema, setEmailAccountHealth, suppressEmail, plainTextToHtml, type ClaimedEmail, type Db,
} from '@crm/db';
import { safeEqual, type SecretBox } from '../integrations/secrets';
import { SECRET_BOX } from '../integrations/runner';
import { DB } from '../tokens';
import { explainMailError, isRetryable, stripQuoted, type MailboxLogin, type Mailer } from './mailer';

export const MAILER = Symbol('MAILER');
export const EMAIL_OPTIONS = Symbol('EMAIL_OPTIONS');
export interface EmailOptions { appUrl: string; linkSecret: string; pauseMs?: number }

type Account = typeof schema.emailAccounts.$inferSelect;

@Injectable()
export class EmailService {
  private readonly log = new Logger('Email');
  private active: Promise<number> | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SECRET_BOX) private readonly box: SecretBox | null,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(EMAIL_OPTIONS) private readonly opts: EmailOptions,
  ) {}

  get ready() { return !!this.box; }

  seal(password: string) {
    if (!this.box) throw new Error('The server encryption key (INTEGRATIONS_ENCRYPTION_KEY) is not set');
    return this.box.seal({ password: password.replace(/\s+/g, '') });
  }

  private login(a: Account): MailboxLogin {
    if (!this.box) throw new Error('The server encryption key (INTEGRATIONS_ENCRYPTION_KEY) is not set');
    const s = this.box.open(a.secretSealed);
    if (!s.password) throw new Error('No app password saved for this address');
    return { email: a.email, password: s.password };
  }

  /** Signs in to the mailbox and records whether it works. */
  async verify(t: TenantDb, accountId: string): Promise<{ ok: boolean; error: string | null }> {
    const a = await loadEmailAccount(t, accountId);
    try {
      await this.mailer.verify(this.login(a));
      await setEmailAccountHealth(t, a.id, true);
      return { ok: true, error: null };
    } catch (e) {
      const error = (e as Error).message;
      await setEmailAccountHealth(t, a.id, false, error);
      return { ok: false, error };
    }
  }

  // ---------------------------------------------------------------- unsubscribe links

  unsubscribeToken(orgId: string, email: string) {
    const payload = Buffer.from(`${orgId}|${email.toLowerCase()}`).toString('base64url');
    const sig = createHmac('sha256', this.opts.linkSecret).update(`unsubscribe:${payload}`).digest().subarray(0, 18).toString('base64url');
    return `${payload}.${sig}`;
  }

  readUnsubscribeToken(token: string): { orgId: string; email: string } | null {
    const [payload, sig] = String(token ?? '').split('.');
    if (!payload || !sig) return null;
    const want = createHmac('sha256', this.opts.linkSecret).update(`unsubscribe:${payload}`).digest().subarray(0, 18).toString('base64url');
    if (!safeEqual(sig, want)) return null;
    const [orgId, email] = Buffer.from(payload, 'base64url').toString('utf8').split('|');
    return orgId && email ? { orgId, email } : null;
  }

  async unsubscribe(token: string, source: string) {
    const who = this.readUnsubscribeToken(token);
    if (!who) return null;
    await suppressEmail(new TenantDb(this.db, who.orgId), who.email, 'unsubscribed', source);
    return who.email;
  }

  private base() { return this.opts.appUrl.replace(/\/$/, ''); }

  // ---------------------------------------------------------------- sending

  /** Starts a short sending pass after the current reply, if anything is waiting. */
  kick(budgetMs = 20_000) {
    const p = (async () => { if (await hasSendableEmails(this.db)) await this.work(budgetMs); })().catch(() => this.log.error({ event: 'mail.send_pass.failed' }));
    waitUntil(p);
  }

  /** Sends queued emails for up to `budgetMs`. Overlapping calls in one process share the running pass. */
  work(budgetMs = 20_000): Promise<number> {
    if (!this.active) this.active = this.pass(budgetMs).finally(() => { this.active = null; });
    return this.active;
  }

  private async pass(budgetMs: number): Promise<number> {
    const until = Date.now() + budgetMs;
    let sent = 0;
    await recoverStaleEmails(this.db);
    const accounts = new Map<string, Account>();
    while (Date.now() < until) {
      // A few at a time, so a cut-short pass leaves little half-done.
      const batch = await claimEmails(this.db, 3);
      if (!batch.length) break;
      for (const e of batch) {
        const t = new TenantDb(this.db, e.orgId);
        if (!accounts.has(e.accountId)) accounts.set(e.accountId, await loadEmailAccount(t, e.accountId));
        if (await this.sendOne(t, e, accounts.get(e.accountId)!)) sent++;
        // Gmail is happier with a steady trickle than a burst.
        if (this.opts.pauseMs !== 0) await new Promise((r) => setTimeout(r, this.opts.pauseMs ?? 800));
      }
    }
    await finishEmailBatches(this.db);
    return sent;
  }

  private async sendOne(t: TenantDb, e: ClaimedEmail, account: Account): Promise<boolean> {
    try {
      const [contact] = await t.select(schema.contacts, eq(schema.contacts.id, e.contactId)).limit(1);
      if (!contact || contact.deletedAt) { await markEmailFailed(t, e, 'The contact was deleted before the email went out', false); return false; }
      const ctx = await mergeContextFor(t, contact as unknown as Record<string, unknown>, account.displayName);
      ctx.email = e.toEmail;
      const r = renderEmail({ subject: e.subject, body: e.body }, ctx);
      const token = this.unsubscribeToken(e.orgId, e.toEmail);
      const page = `${this.base()}/unsubscribe?t=${token}`;
      const oneClick = `${this.base()}/api/email/unsubscribe?t=${token}`;
      const footerText = `\n\n--\nIf you would rather not get these emails, unsubscribe here: ${page}`;
      const footerHtml = `<p style="margin:24px 0 0;font-size:12px;color:#64748B">If you would rather not get these emails, <a href="${page}" style="color:#64748B">unsubscribe here</a>.</p>`;
      const domain = account.email.split('@')[1] ?? 'revhub.local';
      const messageId = `<rh.${e.id}@${domain}>`;
      await this.mailer.send(this.login(account), {
        attachments: e.attachments.map(({ filename, contentType, base64 }) => ({ filename, contentType, content: Buffer.from(base64, 'base64') })),
        from: { name: account.displayName, address: account.email }, to: e.toEmail, subject: r.subject, messageId,
        text: r.text + footerText, html: plainTextToHtml(r.text).replace(/<\/div>$/, `${footerHtml}</div>`),
        headers: { 'List-Unsubscribe': `<${oneClick}>, <mailto:${account.email}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      });
      await markEmailSent(t, e, { messageId, from: account.email, subject: r.subject, text: r.text });
      return true;
    } catch (err) {
      const msg = explainMailError(err);
      const retry = isRetryable(err);
      await markEmailFailed(t, e, msg, retry);
      // A sign-in failure stops this mailbox until an admin checks it, instead of failing every email in turn.
      if (/did not accept|app password|encryption key/i.test(msg)) await setEmailAccountHealth(t, account.id, false, msg);
      this.log.warn({ event: 'mail.send.failed', messageId: e.id });
      return false;
    }
  }

  // ---------------------------------------------------------------- replies

  /** Starts a reply check after the current reply (at most every `minSeconds` per mailbox). */
  kickReplies(orgId?: string, minSeconds = 120) {
    waitUntil(this.checkReplies(orgId, minSeconds).catch(() => this.log.error({ event: 'mail.reply_check.failed' })));
  }

  /** Reads new mail in each active mailbox and logs replies and bounces. Returns how many were logged. */
  async checkReplies(orgId?: string, minSeconds = 120): Promise<{ logged: number; errors: string[] }> {
    let logged = 0;
    const errors: string[] = [];
    for (const a of await activeEmailAccounts(this.db)) {
      if (orgId && a.orgId !== orgId) continue;
      const t = new TenantDb(this.db, a.orgId);
      if (!(await claimReplyCheck(t, a.id, minSeconds))) continue;
      try {
        const pos = a.imapUidValidity !== null && a.imapLastUid !== null ? { uidValidity: a.imapUidValidity, lastUid: a.imapLastUid } : null;
        const next = await this.mailer.readInbox(this.login(a), pos, a.createdAt,
          async (h) => {
            if (h.from.toLowerCase() === a.email.toLowerCase()) return false;
            const daemon = /mailer-daemon|postmaster/i.test(h.from);
            if (daemon) return h.failedRecipients.length > 0 || h.inReplyTo.length > 0;
            if (h.autoSubmitted) return false;
            return incomingMatches(t, a.id, h.from, h.inReplyTo);
          },
          async (m) => {
            if (/mailer-daemon|postmaster/i.test(m.from)) {
              const refs = [...m.inReplyTo, ...(m.text.match(/<rh\.[^<>\s]+>/g) ?? [])];
              await recordBounce(t, m.failedRecipients, refs);
              return;
            }
            const r = await recordIncomingEmail(t, a.id, { messageId: m.messageId, inReplyTo: m.inReplyTo, from: m.from, fromName: m.fromName, to: m.to, subject: m.subject, text: stripQuoted(m.text) || m.text.slice(0, 5000), date: m.date });
            if (r.logged) logged++;
          });
        await saveImapPosition(t, a.id, next);
      } catch (e) {
        const msg = explainMailError(e);
        errors.push(`${a.email}: ${msg}`);
        this.log.warn({ event: 'mail.mailbox_check.failed', accountId: a.id });
      }
    }
    return { logged, errors };
  }

  /** The daily scheduled pass: a long sending run, then a reply check. */
  async scheduled() {
    const sent = await this.work(150_000);
    const replies = await this.checkReplies(undefined, 0);
    return { sent, replies: replies.logged, mailboxErrors: replies.errors.length };
  }
}
