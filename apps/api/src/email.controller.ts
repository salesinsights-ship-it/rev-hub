// Email: templates now; sending and replies are added in later steps.
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  MERGE_FIELDS, createEmailTemplate, deleteEmailTemplate, getEmailTemplate, listEmailTemplates, previewEmailTemplate, updateEmailTemplate,
  type Actor, type EmailTemplateInput, type TenantDb,
} from '@crm/db';
import { Act, Tenant } from './session.guard';

@Controller('email-templates')
export class EmailTemplatesController {
  @Get()
  list(@Tenant() t: TenantDb, @Act() a: Actor) { return listEmailTemplates(t, a); }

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
