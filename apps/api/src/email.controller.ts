// Email: templates, sending addresses, bulk sends, replies and unsubscribing.
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  MERGE_FIELDS, SKIP_LABELS, cancelEmailBatch, createEmailAccount, createEmailBatch, createEmailTemplate, deleteEmailAccount, deleteEmailTemplate,
  emailBatchRecipients, emailBatchSummary, getEmailBatch, getEmailTemplate, invalid, listEmailAccounts, listEmailBatches, listEmailTemplates,
  listSuppressions, loadEmailAccount, previewEmailTemplate, setEmailAccountPaused, startEmailBatch, unsuppressEmail, updateEmailAccount, updateEmailTemplate,
  type Actor, type EmailAccountInput, type EmailTemplateInput, type SendTarget, type TenantDb,
} from '@crm/db';
import { EmailService } from './email/email.service';
import { Act, Can, Public, Tenant } from './session.guard';

@Controller('email-templates')
export class EmailTemplatesController {
  /** Email templates, or WhatsApp templates with ?channel=whatsapp. */
  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor, @Query('channel') channel?: string) { return listEmailTemplates(t, a, channel); }

  /** The fields a template can fill in, for the "Insert field" menu. */
  @Get('fields')
  fields() { return MERGE_FIELDS; }

  /** Fills in a template (saved or still being written) for one contact, or for a sample contact. */
  @Post('preview') @HttpCode(200)
  preview(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: { subject?: string; body?: string; contactId?: string | null }) {
    return previewEmailTemplate(t, a, b ?? {});
  }

  @Post()
  async create(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: EmailTemplateInput) { return { id: await createEmailTemplate(t, a, b ?? {}) }; }

  @Get(':id')
  get(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return getEmailTemplate(t, a, id); }

  @Patch(':id') @HttpCode(204)
  async update(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: EmailTemplateInput) { await updateEmailTemplate(t, a, id, b ?? {}); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await deleteEmailTemplate(t, a, id); }
}

type AccountBody = EmailAccountInput & { password?: string };

@Controller('email')
export class EmailController {
  constructor(private readonly email: EmailService) {}

  /** Whether the server can store app passwords (needs INTEGRATIONS_ENCRYPTION_KEY). */
  @Get('setup')
  setup() { return { encryptionKey: this.email.ready, skipLabels: SKIP_LABELS }; }

  // ---------------------------------------------------------------- sending addresses

  @Get('accounts')
  accounts(@Tenant() t: TenantDb, @Act() a: Actor) { return listEmailAccounts(t, a); }

  /** Adds an address and signs in to it straight away, so the admin knows at once whether it works. */
  @Can('integration', 'manage') @Post('accounts')
  async addAccount(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: AccountBody) {
    const pw = String(b?.password ?? '').trim();
    if (!pw) throw invalid('Paste the app password Google gave you for this address');
    if (!this.email.ready) throw invalid('The server encryption key (INTEGRATIONS_ENCRYPTION_KEY) is not set, so the app password cannot be stored safely');
    const id = await createEmailAccount(t, a, b ?? {}, this.email.seal(pw));
    return { id, ...(await this.email.verify(t, id)) };
  }

  @Can('integration', 'manage') @Patch('accounts/:id')
  async updateAccount(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: AccountBody) {
    const pw = b?.password ? String(b.password).trim() : '';
    await updateEmailAccount(t, a, id, b ?? {}, pw ? this.email.seal(pw) : undefined);
    if (pw) return this.email.verify(t, id);
    return { ok: (await loadEmailAccount(t, id)).status === 'active', error: null };
  }

  @Can('integration', 'manage') @Post('accounts/:id/check') @HttpCode(200)
  check(@Tenant() t: TenantDb, @Param('id') id: string) { return this.email.verify(t, id); }

  @Can('integration', 'manage') @Post('accounts/:id/pause') @HttpCode(204)
  async pause(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await setEmailAccountPaused(t, a, id, true); }

  @Can('integration', 'manage') @Post('accounts/:id/resume') @HttpCode(200)
  async resume(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) {
    await setEmailAccountPaused(t, a, id, false);
    return this.email.verify(t, id);
  }

  @Can('integration', 'manage') @Delete('accounts/:id') @HttpCode(204)
  async removeAccount(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await deleteEmailAccount(t, a, id); }

  // ---------------------------------------------------------------- bulk sends

  /** A draft send for the selected contacts (ids) or every contact matching the table's search and filters. */
  @Post('batches')
  createBatch(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: SendTarget) { return createEmailBatch(t, a, b ?? {}); }

  @Get('batches')
  batches(@Tenant() t: TenantDb, @Act() a: Actor) {
    this.email.kickReplies(t.orgId);
    return listEmailBatches(t, a);
  }

  @Get('batches/:id')
  batch(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return getEmailBatch(t, a, id); }

  @Post('batches/:id/summary') @HttpCode(200)
  summary(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { useOtherEmails?: boolean }) {
    return emailBatchSummary(t, a, id, { useOtherEmails: !!b?.useOtherEmails });
  }

  /** The email exactly as one recipient will get it, before sending. */
  @Post('batches/:id/preview') @HttpCode(200)
  async preview(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { templateId?: string; accountId?: string; contactId?: string; toEmail?: string }) {
    await getEmailBatch(t, a, id);
    const tpl = await getEmailTemplate(t, a, String(b?.templateId ?? ''));
    const acct = b?.accountId ? (await listEmailAccounts(t, a)).find((x) => x.id === b.accountId) : undefined;
    return previewEmailTemplate(t, a, { subject: tpl.subject, body: tpl.body, contactId: b?.contactId ?? null, senderName: acct?.displayName ?? null, toEmail: b?.toEmail ?? null });
  }

  @Post('batches/:id/start') @HttpCode(200)
  async start(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { templateId?: string; accountId?: string; useOtherEmails?: boolean; expectedCount?: number }) {
    const r = await startEmailBatch(t, a, id, b ?? {});
    this.email.kick();
    return r;
  }

  /** Sends some more now (the send page calls this every few seconds while it is open) and returns the progress. */
  @Post('batches/:id/continue') @HttpCode(200)
  async continue(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) {
    const b = await getEmailBatch(t, a, id);
    if (b.status === 'sending') await this.email.work(15_000);
    return getEmailBatch(t, a, id);
  }

  @Post('batches/:id/cancel') @HttpCode(204)
  async cancel(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await cancelEmailBatch(t, a, id); }

  @Get('batches/:id/recipients')
  recipients(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Query() q: { status?: string; offset?: string; limit?: string }) {
    return emailBatchRecipients(t, a, id, { status: q.status || undefined, offset: Number(q.offset) || 0, limit: Number(q.limit) || 100 });
  }

  // ---------------------------------------------------------------- replies and the do-not-email list

  @Post('replies/check') @HttpCode(200)
  async checkReplies(@Tenant() t: TenantDb) { return this.email.checkReplies(t.orgId, 0); }

  @Get('suppressions')
  suppressions(@Tenant() t: TenantDb, @Act() a: Actor) { return listSuppressions(t, a); }

  @Can('integration', 'manage') @Delete('suppressions/:email') @HttpCode(204)
  async unsuppress(@Tenant() t: TenantDb, @Act() a: Actor, @Param('email') email: string) { await unsuppressEmail(t, a, email); }

  // ---------------------------------------------------------------- unsubscribing (public: people outside the CRM)

  /** Which address a link is for, so the page can show it before the person confirms. */
  @Public() @Get('unsubscribe/info')
  info(@Query('t') token: string) {
    const who = this.email.readUnsubscribeToken(token);
    if (!who) throw invalid('This unsubscribe link is not valid. Reply to the email with "unsubscribe" instead.');
    return { email: who.email };
  }

  /** The button on the unsubscribe page, and one-click unsubscribe from Gmail and Yahoo (RFC 8058). */
  @Public() @Post('unsubscribe') @HttpCode(200)
  async unsubscribe(@Query('t') qt: string, @Body() b: { t?: string } | undefined) {
    const email = await this.email.unsubscribe(String(qt || b?.t || ''), qt ? 'One-click unsubscribe' : 'Unsubscribe page');
    if (!email) throw invalid('This unsubscribe link is not valid. Reply to the email with "unsubscribe" instead.');
    return { email };
  }
}
