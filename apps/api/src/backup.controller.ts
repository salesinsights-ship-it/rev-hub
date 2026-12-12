import { BadRequestException, Controller, Get, Headers, HttpException, HttpStatus, Inject, NotFoundException, Query, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { SyncNotAllowed, UnknownBackupTable, backupManifest, backupRows, syncChanges, syncSummary, type Db } from '@crm/db';
import { Public } from './session.guard';
import { DB } from './tokens';

/**
 * Read-only copy of the whole database for the nightly Google Sheet backup (docs/google-sheet-backup.md).
 * Not a signed-in route: the Google script sends the long secret BACKUP_KEY instead, as "Authorization: Bearer <key>".
 * With no BACKUP_KEY set, these addresses answer 503 and give nothing away.
 * Sign-in material is never included (see packages/db/src/backup.ts).
 */
@Public()
@Controller('backup')
export class BackupController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get('manifest')
  async manifest(@Headers('authorization') auth?: string) {
    checkKey(auth);
    return backupManifest(this.db);
  }

  @Get('rows')
  async rows(@Headers('authorization') auth?: string, @Query('table') table?: string, @Query('offset') offset?: string) {
    checkKey(auth);
    if (!table || !/^[a-z_][a-z0-9_]{0,62}$/.test(table)) throw new BadRequestException('Give a table name');
    const start = offset === undefined ? 0 : Number(offset);
    if (!Number.isInteger(start) || start < 0) throw new BadRequestException('offset must be a whole number, 0 or more');
    try {
      return await backupRows(this.db, table, start);
    } catch (e) {
      if (e instanceof UnknownBackupTable) throw new NotFoundException(e.message);
      throw e;
    }
  }

  /** Newest change per followed table; the Sheet asks this first and only pulls tables that moved. */
  @Get('changes-summary')
  async changesSummary(@Headers('authorization') auth?: string) {
    checkKey(auth);
    return syncSummary(this.db);
  }

  /** Rows changed since the cursor, for the REVHUB Sheet's one-minute sync (docs/google-sheet-sync.md). */
  @Get('changes')
  async changes(@Headers('authorization') auth?: string, @Query('table') table?: string, @Query('since') since?: string, @Query('after') after?: string) {
    checkKey(auth);
    if (!table || !/^[a-z_][a-z0-9_]{0,62}$/.test(table)) throw new BadRequestException('Give a table name');
    if (!since) throw new BadRequestException('Give since (a date and time)');
    try {
      return await syncChanges(this.db, table, { since, after: after ?? '' });
    } catch (e) {
      if (e instanceof SyncNotAllowed) throw new BadRequestException(e.message);
      throw e;
    }
  }
}

export const MIN_BACKUP_KEY = 32;

function checkKey(auth: string | undefined, key = process.env.BACKUP_KEY) {
  if (!key || key.length < MIN_BACKUP_KEY) {
    throw new HttpException('Backups are not set up on this server (BACKUP_KEY is missing or shorter than 32 characters)', HttpStatus.SERVICE_UNAVAILABLE);
  }
  const given = /^Bearer (.+)$/.exec(auth ?? '')?.[1] ?? '';
  // Compared as fixed-length digests so the answer time says nothing about how much of the key was right.
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(key).digest();
  if (!given || !timingSafeEqual(a, b)) {
    console.warn('Backup: refused a request with a missing or wrong key');
    throw new UnauthorizedException('Wrong backup key');
  }
}
