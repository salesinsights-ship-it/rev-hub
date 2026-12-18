import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { applyFixes, checkImportDuplicates, cleaningQueue, duplicateGroups, mergeContacts, qualitySummary, verifyChannel, verifyContact, type Actor, type QualityOptions, type TenantDb } from '@crm/db';
import { Act, Tenant } from './session.guard';

/**
 * Data quality and outreach: the dashboard numbers, contact verification, the cleaning review queue, duplicate groups
 * and merging, and the duplicate check before an import. Permissions are checked in @crm/db against the actor's role;
 * nothing here deletes data (a merged contact goes to the recycle bin).
 */
@Controller('quality')
export class QualityController {
  @Get('summary')
  summary(@Tenant() t: TenantDb, @Act() a: Actor, @Query() q: QualityOptions) { return qualitySummary(t, a, q); }

  @Post('verify-channel/:id') @HttpCode(200)
  channel(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { channel?: string; value?: string }) { return verifyChannel(t, a, id, b); }

  @Post('verify/:id') @HttpCode(200)
  verify(@Tenant() t: TenantDb, @Act() a: Actor, @Param('id') id: string, @Body() b: { verified?: boolean }) { return verifyContact(t, a, id, b?.verified !== false); }

  @Get('cleaning')
  cleaning(@Tenant() t: TenantDb, @Act() a: Actor, @Query() q: { limit?: string; offset?: string }) { return cleaningQueue(t, a, { limit: Number(q.limit) || undefined, offset: Number(q.offset) || undefined }); }

  @Post('cleaning/apply') @HttpCode(200)
  apply(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: { fixes?: { id: string; changes: Record<string, unknown>; updatedAt?: string }[] }) { return applyFixes(t, a, b?.fixes ?? []); }

  @Get('duplicates')
  duplicates(@Tenant() t: TenantDb, @Act() a: Actor, @Query() q: { limit?: string }) { return duplicateGroups(t, a, { limit: Number(q.limit) || undefined }); }

  @Post('merge') @HttpCode(200)
  merge(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: { keepId?: string; mergeId?: string }) { return mergeContacts(t, a, String(b?.keepId ?? ''), String(b?.mergeId ?? '')); }

  @Post('import-check') @HttpCode(200)
  importCheck(@Tenant() t: TenantDb, @Act() a: Actor, @Body() b: { objectType?: string; csv?: string; mapping?: Record<string, string> }) {
    return checkImportDuplicates(t, a, { ...b, objectType: b?.objectType === 'contacts' ? 'contact' : b?.objectType });
  }
}
