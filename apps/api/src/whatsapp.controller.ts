// WhatsApp: senders, bulk sends, and the one-at-a-time queue for sending from someone's own phone.
// Templates are the email templates with channel 'whatsapp' (GET /email-templates?channel=whatsapp).
import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  PHONE_DAILY_MAX, WA_SKIP_LABELS, cancelWhatsAppBatch, createWhatsAppBatch, createWhatsAppSender, deleteWhatsAppSender, getEmailTemplate,
  getWhatsAppBatch, invalid, listWhatsAppBatches, listWhatsAppSenders, listWhatsAppSuppressions, nextManualMessage, markManualOpened,
  previewEmailTemplate, recordManualOutcome, startWhatsAppBatch, unsuppressWhatsApp, updateWhatsAppSender, whatsappBatchRecipients,
  whatsappBatchSummary, whatsappSkippedCsv, type Actor, type ManualOutcome, type TenantDb, type WaSendTarget, type WhatsAppSenderInput,
} from '@crm/db';
import { Act, Tenant } from './session.guard';

const OUTCOMES: ManualOutcome[] = ['sent', 'skip', 'not_on_whatsapp', 'opted_out'];

@Controller('whatsapp')
export class WhatsAppController {
  @Get('setup')
  setup() { return { skipLabels: WA_SKIP_LABELS, phoneDailyMax: PHONE_DAILY_MAX, businessApi: false }; }

  // ---------------------------------------------------------------- senders

  @Get('senders')
  senders(@Tenant() t: TenantDb, @Act() a: Actor) { return listWhatsAppSenders(t, a); }

  /** Adds a phone (someone's own WhatsApp). Business API numbers are added once that part is switched on. */
  @Post('senders')
  async addSender(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: WhatsAppSenderInput) {
    if (b?.kind === 'cloud_api') throw invalid('WhatsApp Business numbers can be added once the Business API connection is ready');
    return { id: await createWhatsAppSender(t, a, { ...(b ?? {}), kind: 'phone' }) };
  }

  @Patch('senders/:id') @HttpCode(204)
  async updateSender(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: WhatsAppSenderInput) { await updateWhatsAppSender(t, a, id, b ?? {}); }

  @Delete('senders/:id') @HttpCode(204)
  async removeSender(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await deleteWhatsAppSender(t, a, id); }

  // ---------------------------------------------------------------- bulk sends

  @Post('batches')
  createBatch(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: WaSendTarget) { return createWhatsAppBatch(t, a, b ?? {}); }

  @Get('batches')
  batches(@Tenant() t: TenantDb, @Act() a: Actor) { return listWhatsAppBatches(t, a); }

  @Get('batches/:id')
  batch(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return getWhatsAppBatch(t, a, id); }

  @Post('batches/:id/summary') @HttpCode(200)
  summary(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return whatsappBatchSummary(t, a, id); }

  /** The contacts who will not get a message, and why, as a spreadsheet. */
  @Get('batches/:id/left-out.csv') @Header('content-type', 'text/csv; charset=utf-8') @Header('content-disposition', 'attachment; filename="whatsapp-left-out.csv"')
  leftOut(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return whatsappSkippedCsv(t, a, id); }

  /** The message exactly as one contact will get it. */
  @Post('batches/:id/preview') @HttpCode(200)
  async preview(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { templateId?: string; contactId?: string }) {
    await getWhatsAppBatch(t, a, id);
    const tpl = await getEmailTemplate(t, a, String(b?.templateId ?? ''));
    if (tpl.channel !== 'whatsapp') throw invalid('Choose a WhatsApp template');
    return previewEmailTemplate(t, a, { subject: '', body: tpl.body, contactId: b?.contactId ?? null });
  }

  @Post('batches/:id/start') @HttpCode(200)
  start(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { templateId?: string; senderId?: string; expectedCount?: number }) {
    return startWhatsAppBatch(t, a, id, b ?? {});
  }

  @Post('batches/:id/cancel') @HttpCode(204)
  async cancel(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { await cancelWhatsAppBatch(t, a, id); }

  @Get('batches/:id/recipients')
  recipients(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Query() q: { status?: string; offset?: string; limit?: string }) {
    return whatsappBatchRecipients(t, a, id, { status: q.status || undefined, offset: Number(q.offset) || 0, limit: Number(q.limit) || 100 });
  }

  // ---------------------------------------------------------------- sending from a phone, one at a time

  @Get('batches/:id/next')
  next(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string) { return nextManualMessage(t, a, id); }

  @Post('batches/:id/items/:item/opened') @HttpCode(204)
  async opened(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Param('item') item: string) { await markManualOpened(t, a, id, item); }

  @Post('batches/:id/items/:item/outcome') @HttpCode(200)
  async outcome(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Param('item') item: string, @Body() b: { outcome?: string; text?: string }) {
    if (!OUTCOMES.includes(b?.outcome as ManualOutcome)) throw invalid('Say what happened: sent, skip, not on WhatsApp, or they said no');
    await recordManualOutcome(t, a, id, item, b.outcome as ManualOutcome, b.text ?? null);
    return nextManualMessage(t, a, id);
  }

  // ---------------------------------------------------------------- numbers never to message

  @Get('suppressions')
  suppressions(@Tenant() t: TenantDb, @Act() a: Actor) { return listWhatsAppSuppressions(t, a); }

  @Delete('suppressions/:phone') @HttpCode(204)
  async unsuppress(@Tenant() t: TenantDb, @Act() a: Actor, @Param('phone') phone: string) { await unsuppressWhatsApp(t, a, phone); }
}
