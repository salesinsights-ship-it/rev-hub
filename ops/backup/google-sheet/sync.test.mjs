import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

function harness() {
  const values = { BACKUP_KEY: 'fake', CRM_ADDRESS: 'https://example.invalid', LAST_SYNC_OK: 'previous' };
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => values[k], setProperty: (k, v) => { values[k] = v; },
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { flush() {} },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (alg, bytes) => [...createHash(alg).update(bytes).digest()],
      formatDate: () => 'date', newBlob: data => ({ getBytes: () => Buffer.from(data), setContentType() { return this; }, getDataAsString: () => data }),
      gzip: b => b, ungzip: b => b,
    },
  };
  runInNewContext(readFileSync(new URL('./Code.gs', import.meta.url), 'utf8'), ctx);
  ctx.writeSyncLog_ = ctx.dashboardStatus_ = ctx.buildDashboard_ = () => {};
  ctx.emailFailure_ = () => { ctx.alerted = true; };
  ctx.writeLog_ = e => { ctx.log = e; };
  ctx.pruneOldFiles_ = () => { ctx.pruned = true; };
  ctx.folder_ = () => ({ createFile: blob => ({
    setDescription() {}, getUrl: () => 'fake', getSize: () => blob.getBytes().length,
    getBlob: () => ctx.corrupt ? ctx.Utilities.newBlob('damaged') : blob,
  }) });
  return { ctx, values };
}

test('failed tabs retry without false success and trigger the existing alert threshold', () => {
  const { ctx, values } = harness();
  ctx.LIVE_TABLES = ['contacts', 'deals'];
  const since = new Date().toISOString();
  ctx.getJson_ = url => url.endsWith('summary') ? { tables: { contacts: since, deals: since } } :
    { rows: [{}], cursor: { since, after: 'id' }, next: null };
  let alerts = 0;
  ctx.emailSyncFailure_ = () => alerts++;
  ctx.upsert_ = name => { if (name === 'Deals') throw new Error('private'); return 1; };
  for (let i = 0; i < ctx.ALERT_AFTER_FAILURES; i++) assert.equal(ctx.runSync_('test').ok, false);
  assert.equal(alerts, 1);
  assert.equal(values.LAST_SYNC_OK, 'previous');
  assert.deepEqual(Object.keys(JSON.parse(values.SYNC_CURSORS)), ['contacts']);
  ctx.upsert_ = () => 1;
  assert.equal(ctx.runSync_('test').ok, true);
  assert.equal(values.SYNC_FAILS, '0');
  assert.equal(JSON.parse(values.SYNC_CURSORS).deals.after, 'id');
});

for (const mode of ['valid', 'corrupt', 'drift', 'partial']) test('Drive receipt and retention gate · ' + mode, () => {
  const { ctx, values } = harness();
  ctx.corrupt = mode === 'corrupt';
  ctx.READABLE_TABS = [['Contacts', 'contacts']];
  ctx.writeTab_ = () => mode === 'partial' ? 'truncated' : '';
  ctx.getJson_ = url => url.endsWith('manifest') ? {
    format: 'rev-hub-backup', version: 1, generatedAt: new Date().toISOString(),
    tables: [{ name: 'organizations', rows: 1 }, { name: 'contacts', rows: mode === 'drift' ? 2 : 1 }],
  } : { rows: [{ id: 'one' }], next: null };
  const result = ctx.runBackup_('test');
  assert.equal(result.ok, mode === 'valid');
  assert.equal(!!ctx.pruned, mode === 'valid');
  assert.equal(!!ctx.alerted, mode !== 'valid');
  if (mode === 'valid') assert.match(ctx.log.notes, /SHA-256 [0-9a-f]{64}/);
  if (mode === 'partial') {
    assert.equal(JSON.parse(values.SYNC_CURSORS).contacts, undefined);
    assert.equal(ctx.runSync_('test').ok, false);
  }
});
