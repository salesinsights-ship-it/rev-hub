/**
 * REVHUB: Rev Hub's Google Sheet. Live sync of CRM changes (every minute in working hours) plus the nightly backup.
 * Live sync: docs/google-sheet-sync.md. Backup setup and restore: docs/google-sheet-backup.md.
 *
 * Every night (about 2 AM India time) this script, running on Google's servers under the Sheet owner's account:
 *   1. reads the whole CRM database from Rev Hub's read-only backup address, using the secret backup key;
 *   2. saves it as one compressed file (rev-hub-backup-YYYY-MM-DD-HHmm.json.gz) in the Drive folder "Rev Hub Backups".
 *      This file is the real backup: docs/google-sheet-backup.md explains how to restore it;
 *   3. refreshes the readable tabs (Contacts, Leads, Deals...) in this Sheet;
 *   4. adds a row to the "Backup log" tab, and emails the Sheet owner if anything went wrong;
 *   5. moves files older than 30 days to the Drive bin, keeping the first file of each month for a year.
 *
 * Passwords, sign-in sessions and integration secrets are never sent by Rev Hub, so they are not in any of this.
 */

// ---- Settings you may change -------------------------------------------------------------------------------------

/** Readable tabs: [tab name, CRM table]. The Drive file always holds every table, whatever is listed here. */
var READABLE_TABS = [
  ['Contacts', 'contacts'],
  ['Schools', 'school_branches'],
  ['School groups', 'school_groups'],
  ['Leads', 'leads'],
  ['Deals', 'deals'],
  ['Tasks & activities', 'activities'],
  ['Users', 'users'],
  ['Products', 'products'],
  ['Pipeline stages', 'pipeline_stages'],
];
var TIME_ZONE = 'Asia/Kolkata';
var RUN_AT_HOUR = 2;            // 2 AM India time (Google runs it some time within that hour)
var KEEP_DAYS = 30;             // every file from the last 30 days...
var KEEP_MONTHLY_MONTHS = 12;   // ...plus the first file of each month for 12 months
var FOLDER_NAME = 'Rev Hub Backups';
var LOG_TAB = 'Backup log';
var DEFAULT_CRM_ADDRESS = 'https://web-rho-one-73.vercel.app';

/** Live sync: CRM tables that update in this Sheet within about a minute (Pipeline stages has no change time: nightly only). */
var LIVE_TABLES = ['contacts', 'school_branches', 'school_groups', 'leads', 'deals', 'activities', 'users', 'products'];
/**
 * Live sync runs every minute between these hours (India time), Monday to Saturday. Outside them it waits, so the
 * free Neon database can sleep at night; the 2 AM run rebuilds every tab anyway. Set SYNC_DAYS to 7 to include Sunday.
 */
var SYNC_FROM_HOUR = 8;
var SYNC_TO_HOUR = 21;
var SYNC_DAYS = 6;
var SYNC_REWIND_MS = 2 * 60 * 1000; // each run re-reads the last 2 minutes; rows are matched on ID, so nothing doubles
var SYNC_LOG_TAB = 'Sync log';
var DASHBOARD_TAB = 'Dashboard';
var SYNC_LOG_KEEP = 1000;
var ALERT_AFTER_FAILURES = 10;   // one email after 10 failed runs in a row (about 10 minutes)
/** Columns left out of the readable tabs (one organisation, so its ID says nothing). The Drive file keeps them. */
var HIDDEN_COLUMNS = ['org_id'];
var HEADER_BG = '#0F172A';
var HEADER_INK = '#FFFFFF';

// ---- Menu --------------------------------------------------------------------------------------------------------

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('REVHUB')
    .addItem('Sync now', 'syncNow')
    .addItem('Turn on live sync', 'turnOnLiveSync')
    .addItem('Turn off live sync', 'turnOffLiveSync')
    .addSeparator()
    .addItem('Back up now (rebuilds every tab)', 'backUpNow')
    .addItem('Set up (first time)', 'setUp')
    .addItem('Change the backup key', 'changeKey')
    .addToUi();
}

/** First-time setup: asks for the backup key, makes the Drive folder and the nightly schedule, then backs up once. */
function setUp() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  if (!askForKey_(ui, props, 'Rev Hub backup: paste the backup key')) return;
  var result = finishSetup_();
  ui.alert(result.ok
    ? 'Set up. The first backup worked (' + result.total + ' rows). From now on it runs every night around ' + RUN_AT_HOUR + ' AM India time. See the "' + LOG_TAB + '" tab.'
    : 'Set up, but the first backup failed: ' + result.error + '\n\nCheck the key, then use REVHUB → Back up now.');
}

/**
 * Setup without any pop-up box, for when the key box does not appear.
 * 1. Apps Script editor → Project Settings (gear) → Script Properties → Add script property:
 *    property BACKUP_KEY, value the key from Vercel → Save script properties.
 * 2. Editor → choose setUpFromEditor in the function list → Run. The result is in the Execution log and the Backup log tab.
 */
function setUpFromEditor() {
  var key = (PropertiesService.getScriptProperties().getProperty('BACKUP_KEY') || '').trim();
  if (key.length < 32) throw new Error('No backup key saved yet. Project Settings → Script Properties → add BACKUP_KEY with the key from Vercel, then run this again.');
  var result = finishSetup_();
  if (!result.ok) throw new Error('Set up, but the first backup failed: ' + result.error);
  Logger.log('Set up. The first backup worked (' + result.total + ' rows). It now runs every night around ' + RUN_AT_HOUR + ' AM India time.');
}

/** Everything setup does after the key is saved: address, folder, log tab, nightly trigger, first backup. */
function finishSetup_() {
  // The address is DEFAULT_CRM_ADDRESS above: change it there if Rev Hub moves.
  PropertiesService.getScriptProperties().setProperty('CRM_ADDRESS', DEFAULT_CRM_ADDRESS.replace(/\/+$/, ''));
  folder_();
  logSheet_();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'nightlyBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('nightlyBackup').timeBased().everyDays(1).atHour(RUN_AT_HOUR).inTimezone(TIME_ZONE).create();
  return runBackup_('First backup (setup)');
}

function changeKey() {
  var ui = SpreadsheetApp.getUi();
  if (askForKey_(ui, PropertiesService.getScriptProperties(), 'Change the backup key')) ui.alert('Saved. Use REVHUB → Sync now to check it.');
}

function askForKey_(ui, props, title) {
  var key = ui.prompt(title, 'Paste the backup key (the BACKUP_KEY value from Vercel, project "api"). It is stored only in this script.', ui.ButtonSet.OK_CANCEL);
  if (key.getSelectedButton() !== ui.Button.OK) return false;
  var k = key.getResponseText().trim();
  if (k.length < 32) { ui.alert('That key is too short. It must be at least 32 characters, exactly as saved in Vercel.'); return false; }
  props.setProperty('BACKUP_KEY', k);
  return true;
}

function backUpNow() {
  var result = runBackup_('Run by hand');
  SpreadsheetApp.getUi().alert(result.ok ? 'Backup finished: ' + result.total + ' rows. See the "' + LOG_TAB + '" tab.' : 'Backup failed: ' + result.error);
}

/** Called by the nightly schedule. */
function nightlyBackup() {
  var result = runBackup_('Nightly');
  if (!result.ok) throw new Error('Nightly export failed. Check the Backup log and trigger history.');
}

// ---- The backup --------------------------------------------------------------------------------------------------

function digest_(blob) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, blob.getBytes())
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function runBackup_(how) {
  var started = new Date();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10 * 1000)) return { ok: false, error: 'Another backup is already running' };
  var entry = { started: started, how: how, status: 'Failed', total: 0, perTable: '', file: '', sizeKb: '', notes: '' };
  try {
    var props = PropertiesService.getScriptProperties();
    var base = props.getProperty('CRM_ADDRESS');
    var key = props.getProperty('BACKUP_KEY');
    if (!base || !key) throw new Error('Not set up yet: use REVHUB → Set up (first time)');

    var manifest = getJson_(base + '/api/backup/manifest', key);
    if (manifest.format !== 'rev-hub-backup') throw new Error('Rev Hub did not answer with a backup list. Is the address right?');

    var backup = {
      format: manifest.format,
      version: manifest.version,
      generatedAt: manifest.generatedAt,
      migrations: manifest.migrations,
      skippedTables: manifest.skippedTables,
      blankedColumns: {},
      tables: {},
    };
    var counts = [];
    var warnings = [];
    manifest.tables.forEach(function (t) {
      var rows = [];
      var offset = 0;
      while (offset !== null) {
        var page = getJson_(base + '/api/backup/rows?table=' + encodeURIComponent(t.name) + '&offset=' + offset, key);
        Array.prototype.push.apply(rows, page.rows);
        offset = page.next;
      }
      backup.tables[t.name] = { rows: rows };
      if (t.blanked && t.blanked.length) backup.blankedColumns[t.name] = t.blanked;
      // Someone working in the CRM during the backup can change a count; the file is still usable.
      if (rows.length !== t.rows) warnings.push(t.name + ' changed during the backup (' + t.rows + ' → ' + rows.length + ')');
      entry.total += rows.length;
      if (rows.length) counts.push(t.name + ' ' + rows.length);
    });
    entry.perTable = counts.join(', ');

    // 1. The real backup: one compressed file in Drive.
    var name = 'rev-hub-backup-' + Utilities.formatDate(started, TIME_ZONE, 'yyyy-MM-dd-HHmm') + '.json.gz';
    var json = JSON.stringify(backup);
    var gz = Utilities.gzip(Utilities.newBlob(json, 'application/json', name.replace(/\.gz$/, '')), name);
    var expected = digest_(gz);
    var file = folder_().createFile(gz);
    file.setDescription('Rev Hub backup, ' + entry.total + ' rows. Restore: docs/google-sheet-backup.md');
    // Read it back and check it opens, so a broken file is reported tonight and not on the day it is needed.
    var saved = file.getBlob();
    if (digest_(saved) !== expected) throw new Error('Drive export checksum mismatch');
    var check = JSON.parse(Utilities.ungzip(saved.setContentType('application/x-gzip')).getDataAsString());
    if (check.format !== 'rev-hub-backup' || Object.keys(check.tables).length !== manifest.tables.length) throw new Error('The saved file did not read back correctly');
    if (!manifest.tables.length || !check.tables.organizations || !check.tables.organizations.rows.length) throw new Error('Missing organization data');
    manifest.tables.forEach(function (t) {
      var table = check.tables[t.name];
      if (!table || !Array.isArray(table.rows) || table.rows.length !== t.rows) throw new Error('Table count changed during export. Retry before retention cleanup.');
    });
    entry.receipt = 'Drive read-back verified ' + new Date().toISOString() + ' · ' + file.getSize() + ' bytes · SHA-256 ' + expected;
    entry.file = file.getUrl();
    entry.sizeKb = Math.round(file.getSize() / 1024);

    // Only a complete, flushed tab may advance its own cursor.
    var cursors = JSON.parse(props.getProperty('SYNC_CURSORS') || '{}');
    var incomplete = [];
    READABLE_TABS.forEach(function (tab) {
      var t = backup.tables[tab[1]];
      try {
        if (!t) throw new Error('Missing table');
        var note = writeTab_(tab[0], t.rows);
        if (note) { warnings.push(note); incomplete.push(tab[1]); return; }
        SpreadsheetApp.flush();
        if (LIVE_TABLES.indexOf(tab[1]) >= 0) cursors[tab[1]] = { since: manifest.generatedAt, after: '' };
      } catch (e) {
        incomplete.push(tab[1]);
        warnings.push(tab[0] + ' was not rebuilt. Retry the full rebuild.');
      }
    });
    props.setProperty('SYNC_INCOMPLETE', JSON.stringify(incomplete));
    props.setProperty('SYNC_CURSORS', JSON.stringify(cursors));
    if (incomplete.length) throw new Error(warnings.join('; '));
    try { buildDashboard_(); } catch (e) { warnings.push('Dashboard not rebuilt: ' + e.message); }

    // 3. Old files to the bin.
    var removed = pruneOldFiles_(started);
    if (removed) warnings.push(removed + ' old backup file(s) moved to the Drive bin');

    entry.status = warnings.some(function (w) { return !/moved to the Drive bin/.test(w); }) ? 'Done with warnings' : 'Done';
    entry.notes = [entry.receipt].concat(warnings).join('; ');
    return { ok: true, total: entry.total };
  } catch (e) {
    entry.status = 'Failed';
    entry.notes = entry.receipt ? entry.receipt + ' · Sheet refresh or retention failed. Review incomplete tabs and rerun.' : 'Export verification failed. Check the schedule, authorization and table counts. Retry without removing prior copies.';
    emailFailure_(entry);
    return { ok: false, error: entry.notes };
  } finally {
    try { writeLog_(entry, new Date()); } catch (e) { /* the log itself failed: the email above still went out */ }
    lock.releaseLock();
  }
}

/** GET with the key; tries again up to 3 times, because the database can take a few seconds to wake up. */
function getJson_(url, key) {
  var last = '';
  for (var attempt = 1; attempt <= 3; attempt++) {
    var res = UrlFetchApp.fetch(url, { method: 'get', headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true, followRedirects: false });
    var code = res.getResponseCode();
    if (code === 200) return JSON.parse(res.getContentText());
    if (code === 401) throw new Error('Rev Hub refused the backup key. Check that it matches BACKUP_KEY in Vercel (project "api"), then use Change the backup key.');
    if (code === 503) throw new Error('Backups are not switched on in Rev Hub yet: BACKUP_KEY is not set in Vercel (project "api"), or the API has not been redeployed since.');
    if (code === 404 && url.indexOf('/manifest') > 0) throw new Error('Rev Hub has no backup address at ' + url + '. Is the address right, and is the latest version deployed?');
    last = 'HTTP ' + code;
    Utilities.sleep(5000 * attempt);
  }
  throw new Error('Rev Hub did not answer (' + last + ')');
}

// ---- Drive -------------------------------------------------------------------------------------------------------

function folder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('FOLDER_ID');
  if (id) {
    try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* deleted: make a new one */ }
  }
  var found = DriveApp.getFoldersByName(FOLDER_NAME);
  var folder = found.hasNext() ? found.next() : DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('FOLDER_ID', folder.getId());
  return folder;
}

/** Keeps every file from the last KEEP_DAYS days and the first file of each month for KEEP_MONTHLY_MONTHS months. */
function pruneOldFiles_(now) {
  var files = [];
  var it = folder_().getFiles();
  while (it.hasNext()) {
    var f = it.next();
    if (/^rev-hub-backup-\d{4}-\d{2}-\d{2}-\d{4}\.json\.gz$/.test(f.getName())) files.push(f);
  }
  files.sort(function (a, b) { return a.getName() < b.getName() ? -1 : 1; }); // names sort by date
  var firstOfMonth = {};
  files.forEach(function (f) { var m = f.getName().slice(15, 22); if (!firstOfMonth[m]) firstOfMonth[m] = f.getName(); });
  var dayMs = 24 * 3600 * 1000;
  var removed = 0;
  files.forEach(function (f) {
    var n = f.getName();
    var d = new Date(n.slice(15, 25) + 'T00:00:00+05:30');
    var age = (now.getTime() - d.getTime()) / dayMs;
    var keep = age <= KEEP_DAYS || (firstOfMonth[n.slice(15, 22)] === n && age <= KEEP_MONTHLY_MONTHS * 31);
    if (!keep) { f.setTrashed(true); removed++; }
  });
  return removed;
}

// ---- Sheet -------------------------------------------------------------------------------------------------------

var MAX_CELL = 50000;        // Google Sheets' limit per cell
var MAX_TAB_CELLS = 2000000; // keep each tab well inside the 10 million cells a whole Sheet may hold

/** Replaces a tab's contents with the rows. Returns a note if the tab had to be cut short. */
function writeTab_(name, rows) {
  var ss = sheet_();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getFilter()) sh.getFilter().remove();
  sh.clearContents();
  var cols = [];
  rows.forEach(function (r) { Object.keys(r).forEach(function (k) { if (cols.indexOf(k) < 0 && HIDDEN_COLUMNS.indexOf(k) < 0) cols.push(k); }); });
  if (!cols.length) { sh.getRange(1, 1).setValue('No rows in the CRM yet'); return ''; }
  var idAt = cols.indexOf('id');
  if (idAt > 0) { cols.splice(idAt, 1); cols.unshift('id'); } // the record ID is always column A
  var note = '';
  var maxRows = Math.floor(MAX_TAB_CELLS / cols.length) - 1;
  var list = rows;
  if (rows.length > maxRows) { list = rows.slice(0, maxRows); note = name + ' tab shows the first ' + maxRows + ' of ' + rows.length + ' rows (the Drive file has all)'; }
  var values = [cols.map(label_)].concat(list.map(function (r) { return cols.map(function (c) { return cell_(r[c]); }); }));
  if (sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
  if (sh.getMaxRows() < values.length) sh.insertRowsAfter(sh.getMaxRows(), values.length - sh.getMaxRows());
  // Plain text, so Sheets does not turn phone numbers or dates into numbers (amounts stay numbers: they arrive as numbers).
  sh.getRange(1, 1, values.length, cols.length).setNumberFormat('@').setValues(values);
  formatTab_(sh);
  return note;
}

/** "lead_status" → "Lead status", "owner_id" → "Owner ID", "id" → "ID". */
function label_(col) {
  if (col === 'id') return 'ID';
  var s = col.replace(/_id$/, ' ID').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function sheet_() {
  return SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
}

/** Readable header, frozen top row, a filter over the data, status colours, and a warning before anyone types here. */
function formatTab_(sh) {
  var lastCol = sh.getLastColumn();
  var lastRow = Math.max(sh.getLastRow(), 2);
  if (!lastCol) return;
  var header = sh.getRange(1, 1, 1, lastCol);
  header.setFontWeight('bold').setBackground(HEADER_BG).setFontColor(HEADER_INK).setWrap(false);
  sh.setFrozenRows(1);
  sh.setFrozenColumns(1);
  if (sh.getFilter()) sh.getFilter().remove();
  sh.getRange(1, 1, lastRow, lastCol).createFilter();
  var names = header.getValues()[0];
  var rules = [];
  var col = function (n) { var i = names.indexOf(n); return i < 0 ? null : columnLetter_(i + 1); };
  var data = sh.getRange(2, 1, Math.max(lastRow - 1, 1), lastCol);
  var deleted = col('Deleted at');
  if (deleted) {
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$' + deleted + '2<>""')
      .setFontColor('#9AA3AF').setStrikethrough(true).setRanges([data]).build());
  }
  var colour = function (name, values, bg, ink) {
    var c = col(name);
    if (!c) return;
    var range = sh.getRange(c + '2:' + c + lastRow);
    values.forEach(function (v) {
      rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(v).setBackground(bg).setFontColor(ink).setRanges([range]).build());
    });
  };
  colour('Lead status', ['Interested', 'Qualified', 'Connected'], '#E8F5E9', '#1B5E20');
  colour('Lead status', ['Attempting', 'Call back later', 'In progress', 'Open', 'New'], '#FFF8E1', '#7A5A00');
  colour('Lead status', ['Not interested', 'Disqualified', 'Do not contact', 'Wrong contact'], '#FDECEA', '#8E1B1B');
  colour('Status', ['done', 'active'], '#E8F5E9', '#1B5E20');
  colour('Status', ['open'], '#FFF8E1', '#7A5A00');
  colour('Status', ['deactivated'], '#FDECEA', '#8E1B1B');
  colour('Lifecycle stage', ['Customer'], '#E8F5E9', '#1B5E20');
  sh.setConditionalFormatRules(rules);
  // Warning-only protection: anyone can still type, but is told the CRM will overwrite it.
  var p = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET)[0] || sh.protect();
  p.setDescription('Filled by Rev Hub. Change records in the CRM: edits here are overwritten by the next sync.').setWarningOnly(true);
}

function columnLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** One value as a plain cell: never a formula, never longer than Sheets allows. */
function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  // CRM times arrive in UTC (2026-12-12T07:33:10.123+00:00); show them as India time, one format everywhere.
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)) {
    var d = new Date(v);
    if (!isNaN(d.getTime())) return Utilities.formatDate(d, TIME_ZONE, 'yyyy-MM-dd HH:mm:ss');
  }
  var s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (s.length > MAX_CELL - 20) s = s.slice(0, MAX_CELL - 20) + ' …(cut)';
  // A leading = + - @ would make Sheets treat text from the CRM as a formula; the apostrophe keeps it as text.
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

var LOG_HEADER = ['Started (India time)', 'How', 'Status', 'Took (s)', 'Total rows', 'Rows per table', 'Backup file', 'Size (KB)', 'Notes'];

function logSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  var sh = ss.getSheetByName(LOG_TAB);
  if (!sh) {
    sh = ss.insertSheet(LOG_TAB, 0);
    sh.getRange(1, 1, 1, LOG_HEADER.length).setValues([LOG_HEADER]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.setColumnWidth(6, 420);
    sh.setColumnWidth(9, 360);
  }
  return sh;
}

/** Newest run on top. */
function writeLog_(e, finished) {
  var sh = sheet_().getSheetByName(LOG_TAB) || logSheet_();
  sh.insertRowAfter(1);
  sh.getRange(2, 1, 1, LOG_HEADER.length).setValues([[
    Utilities.formatDate(e.started, TIME_ZONE, 'yyyy-MM-dd HH:mm:ss'),
    e.how,
    e.status,
    Math.round((finished.getTime() - e.started.getTime()) / 1000),
    e.total,
    cell_(e.perTable),
    e.file,
    e.sizeKb,
    cell_(e.notes),
  ]]).setFontWeight('normal');
  var colour = e.status === 'Done' ? '#E8F5E9' : e.status === 'Failed' ? '#FDECEA' : '#FFF8E1';
  sh.getRange(2, 1, 1, LOG_HEADER.length).setBackground(colour);
}

function emailFailure_(e) {
  try {
    var to = Session.getEffectiveUser().getEmail();
    if (!to) return;
    var ss = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
    MailApp.sendEmail(to, 'Rev Hub backup failed', [
      'Tonight\'s Rev Hub backup did not finish.',
      '',
      'Started: ' + Utilities.formatDate(e.started, TIME_ZONE, 'yyyy-MM-dd HH:mm') + ' (India time)',
      'Problem: ' + e.notes,
      '',
      'Review previous verified files in the Drive folder "' + FOLDER_NAME + '".',
      'Backup log: ' + (ss ? ss.getUrl() : '(open the REVHUB sheet)'),
    ].join('\n'));
  } catch (err) { /* no mail quota left: the log row still shows the failure */ }
}

// ---- Live sync ---------------------------------------------------------------------------------------------------
//
// Every minute (in working hours) the script asks Rev Hub which tables changed, pulls only the changed rows, and
// writes each over the row with the same ID (or adds it at the bottom). Rev Hub's database stays the source of truth:
// if Rev Hub or Google is unreachable, the stored position (cursor) does not move and the next run catches up.

var TAB_OF = {};
READABLE_TABS.forEach(function (t) { TAB_OF[t[1]] = t[0]; });
var SYNC_LOG_HEADER = ['Time (India)', 'How', 'Status', 'Rows synced', 'Per tab', 'Took (s)', 'Notes'];

/** Called by the one-minute schedule. */
function liveSync() {
  if (!inSyncHours_(new Date())) return;
  runSync_('Every minute');
}

function syncNow() {
  var r = runSync_('Run by hand');
  SpreadsheetApp.getUi().alert(r.busy ? 'A backup or sync is running right now. Try again in a few minutes.'
    : r.ok ? 'Synced. ' + r.total + ' changed row(s) written. See the "' + SYNC_LOG_TAB + '" tab.' : 'Sync failed: ' + r.error);
}

function turnOnLiveSync() {
  var r = switchOnLiveSync_();
  SpreadsheetApp.getUi().alert(r);
}

/** The same as REVHUB → Turn on live sync, for running from the Apps Script editor (result in the Execution log). */
function turnOnLiveSyncFromEditor() {
  Logger.log(switchOnLiveSync_());
}

function switchOnLiveSync_() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('CRM_ADDRESS') || !props.getProperty('BACKUP_KEY')) return 'Use REVHUB → Set up (first time) first.';
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'liveSync') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('liveSync').timeBased().everyMinutes(1).create();
  syncLogSheet_();
  // Rebuild every tab once in the new layout; live sync carries on from that moment.
  var b = runBackup_('Live sync switched on');
  return b.ok
    ? 'Live sync is on. Changes in Rev Hub now reach this Sheet within about a minute, ' + SYNC_FROM_HOUR + ':00–' + SYNC_TO_HOUR + ':00 India time, ' + (SYNC_DAYS === 7 ? 'every day' : 'Monday to Saturday') + '. The 2 AM run rebuilds every tab.'
    : 'Live sync is on, but rebuilding the tabs failed: ' + b.error + '. It will retry by itself.';
}

function turnOffLiveSync() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'liveSync') { ScriptApp.deleteTrigger(t); n++; } });
  SpreadsheetApp.getUi().alert(n ? 'Live sync is off. The nightly backup still runs.' : 'Live sync was not on.');
}

function inSyncHours_(now) {
  var h = Number(Utilities.formatDate(now, TIME_ZONE, 'H'));
  var day = Number(Utilities.formatDate(now, TIME_ZONE, 'u')); // 1 = Monday … 7 = Sunday
  return h >= SYNC_FROM_HOUR && h < SYNC_TO_HOUR && day <= SYNC_DAYS;
}

function runSync_(how) {
  var started = new Date();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return { ok: false, busy: true };
  var props = PropertiesService.getScriptProperties();
  var entry = { how: how, status: 'Done', total: 0, per: [], notes: [] };
  try {
    var base = props.getProperty('CRM_ADDRESS');
    var key = props.getProperty('BACKUP_KEY');
    if (!base || !key) throw new Error('Not set up yet: use REVHUB → Set up (first time)');
    var cursors = JSON.parse(props.getProperty('SYNC_CURSORS') || '{}');
    var incomplete = JSON.parse(props.getProperty('SYNC_INCOMPLETE') || '[]');
    if (incomplete.length) throw new Error('A tab requires a full rebuild');
    var summary = getJson_(base + '/api/backup/changes-summary', key);
    LIVE_TABLES.forEach(function (table) {
      var newest = summary.tables[table];
      // No cursor yet (first run after an older setup): look back far enough to cover the last nightly rebuild.
      var cur = cursors[table] || { since: new Date(started.getTime() - 26 * 3600 * 1000).toISOString(), after: '' };
      if (!newest || Date.parse(newest) <= Date.parse(cur.since)) return;
      try {
        var page = { since: new Date(Date.parse(cur.since) - SYNC_REWIND_MS).toISOString(), after: '' };
        var rows = [];
        var last = cur;
        while (page) {
          var got = getJson_(base + '/api/backup/changes?table=' + table + '&since=' + encodeURIComponent(page.since) + '&after=' + encodeURIComponent(page.after), key);
          Array.prototype.push.apply(rows, got.rows);
          last = got.cursor;
          page = got.next;
        }
        var written = upsert_(TAB_OF[table], rows);
        SpreadsheetApp.flush();
        cursors[table] = last;
        props.setProperty('SYNC_CURSORS', JSON.stringify(cursors)); // saved per tab, so a later failure keeps this progress
        if (written) { entry.total += written; entry.per.push(TAB_OF[table] + ' ' + written); }
      } catch (e) {
        entry.notes.push(TAB_OF[table] + ' refresh failed');
      }
    });
    if (entry.notes.length) throw new Error('Partial refresh');
    props.setProperty('SYNC_FAILS', '0');
    props.setProperty('LAST_SYNC_OK', started.toISOString());
    return { ok: true, total: entry.total };
  } catch (e) {
    entry.status = 'Failed';
    if (!entry.notes.length) entry.notes.push('Sync failed. Check the connection and rebuild incomplete tabs.');
    var fails = Number(props.getProperty('SYNC_FAILS') || '0') + 1;
    props.setProperty('SYNC_FAILS', String(fails));
    if (fails === ALERT_AFTER_FAILURES) emailSyncFailure_(entry.notes.join('; '));
    return { ok: false, error: entry.notes.join('; ') };
  } finally {
    try {
      // Quiet minutes are not logged; anything written or any problem is.
      if (entry.total || entry.status !== 'Done' || how !== 'Every minute') writeSyncLog_(started, entry);
      dashboardStatus_(props);
    } catch (err) { /* logging must never stop the sync */ }
    lock.releaseLock();
  }
}

/** Writes rows over the rows with the same ID, adds new ones at the bottom. Returns how many rows it wrote. */
function upsert_(tabName, rows) {
  if (!rows.length) return 0;
  var sh = sheet_().getSheetByName(tabName);
  if (!sh) throw new Error('the "' + tabName + '" tab is missing: use REVHUB → Back up now to rebuild it');
  // Newest version of each record only (rows arrive oldest change first).
  var byId = {};
  rows.forEach(function (r) { byId[String(r.id)] = r; });
  var lastCol = sh.getLastColumn();
  var header = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  if (header[0] !== 'ID' && header[0] !== 'id') {
    // An empty tab ("No rows in the CRM yet"): start it from these rows.
    var all = Object.keys(byId).map(function (k) { return byId[k]; });
    writeTab_(tabName, all);
    return all.length;
  }
  // Which CRM column sits in which Sheet column; new CRM columns go on the right.
  var keys = Object.keys(rows[0]).filter(function (k) { return HIDDEN_COLUMNS.indexOf(k) < 0; });
  var colOf = {};
  keys.forEach(function (k) {
    var i = header.indexOf(label_(k));
    if (i < 0) i = header.indexOf(k);
    if (i < 0) { header.push(label_(k)); i = header.length - 1; }
    colOf[k] = i;
  });
  var width = header.length;
  var grew = width > lastCol;
  if (grew) {
    if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
    sh.getRange(1, lastCol + 1, sh.getMaxRows(), width - lastCol).setNumberFormat('@');
    sh.getRange(1, 1, 1, width).setValues([header]);
  }
  var lastRow = sh.getLastRow();
  var ids = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, 1).getDisplayValues() : [];
  var rowOf = {};
  ids.forEach(function (v, i) { if (v[0]) rowOf[v[0]] = i + 2; });
  var toValues = function (r, existing) {
    var out = existing ? existing.slice() : header.map(function () { return ''; });
    while (out.length < width) out.push('');
    keys.forEach(function (k) { out[colOf[k]] = cell_(r[k]); });
    return out;
  };
  var updates = [];
  var adds = [];
  Object.keys(byId).forEach(function (id) {
    if (rowOf[id]) updates.push({ row: rowOf[id], r: byId[id] }); else adds.push(toValues(byId[id], null));
  });
  // Rows already up to date (the 2-minute look-back re-reads some) are left alone and not counted.
  // Sheets drops the protective leading apostrophe when it stores text, so compare without it.
  var bare = function (x) { var v = String(x); return v.charAt(0) === "'" ? v.slice(1) : v; };
  var same = function (a, b) { return a.length === b.length && a.every(function (x, i) { return bare(x) === bare(b[i]); }); };
  var changed = 0;
  if (updates.length > 200) {
    // Many changes (for example after an import): patch the whole block in memory and write it once.
    var block = sh.getRange(2, 1, lastRow - 1, width);
    var vals = block.getValues();
    updates.forEach(function (u) {
      var next = toValues(u.r, vals[u.row - 2]);
      if (!same(next, vals[u.row - 2])) { vals[u.row - 2] = next; changed++; }
    });
    if (changed) block.setValues(vals);
  } else {
    updates.forEach(function (u) {
      var range = sh.getRange(u.row, 1, 1, width);
      var was = range.getValues()[0];
      var next = toValues(u.r, was);
      if (same(next, was)) return;
      range.setValues([next]);
      changed++;
    });
  }
  if (adds.length) {
    if (sh.getMaxRows() < lastRow + adds.length) sh.insertRowsAfter(sh.getMaxRows(), lastRow + adds.length - sh.getMaxRows());
    sh.getRange(lastRow + 1, 1, adds.length, width).setNumberFormat('@').setValues(adds);
  }
  if (adds.length || grew) formatTab_(sh); // the filter and colours then cover the new rows and columns
  return changed + adds.length;
}

function syncLogSheet_() {
  var ss = sheet_();
  var sh = ss.getSheetByName(SYNC_LOG_TAB);
  if (!sh) {
    sh = ss.insertSheet(SYNC_LOG_TAB);
    sh.getRange(1, 1, 1, SYNC_LOG_HEADER.length).setValues([SYNC_LOG_HEADER]).setFontWeight('bold').setBackground(HEADER_BG).setFontColor(HEADER_INK);
    sh.setFrozenRows(1);
    sh.setColumnWidth(5, 360);
    sh.setColumnWidth(7, 420);
  }
  return sh;
}

/** Newest run on top; keeps the last SYNC_LOG_KEEP runs. */
function writeSyncLog_(started, e) {
  var sh = syncLogSheet_();
  sh.insertRowAfter(1);
  sh.getRange(2, 1, 1, SYNC_LOG_HEADER.length).setValues([[
    Utilities.formatDate(started, TIME_ZONE, 'yyyy-MM-dd HH:mm:ss'), e.how, e.status, e.total, cell_(e.per.join(', ')),
    Math.round((new Date().getTime() - started.getTime()) / 1000), cell_(e.notes.join('; ')),
  ]]).setFontWeight('normal').setFontColor('#000000')
    .setBackground(e.status === 'Done' ? '#E8F5E9' : e.status === 'Failed' ? '#FDECEA' : '#FFF8E1');
  if (sh.getLastRow() > SYNC_LOG_KEEP + 1) sh.deleteRows(SYNC_LOG_KEEP + 2, sh.getLastRow() - SYNC_LOG_KEEP - 1);
}

function emailSyncFailure_(problem) {
  try {
    var to = Session.getEffectiveUser().getEmail();
    if (!to) return;
    MailApp.sendEmail(to, 'REVHUB live sync is failing', [
      'The REVHUB Sheet has not been able to sync from Rev Hub for the last ' + ALERT_AFTER_FAILURES + ' tries.',
      '',
      'Problem: ' + problem,
      '',
      'Nothing is lost: Rev Hub keeps every change, and the Sheet catches up by itself once it can connect again.',
      'Sheet: ' + sheet_().getUrl(),
    ].join('\n'));
  } catch (err) { /* no mail quota left: the Sync log still shows it */ }
}

// ---- Dashboard ---------------------------------------------------------------------------------------------------

/** The Dashboard is formulas over the tabs, so it moves with every sync. Rebuilt by each backup run. */
function buildDashboard_() {
  var ss = sheet_();
  var sh = ss.getSheetByName(DASHBOARD_TAB) || ss.insertSheet(DASHBOARD_TAB, 0);
  sh.clear();
  sh.setConditionalFormatRules([]);
  var c = function (tab, name) { return "INDEX('" + tab + "'!A:BZ,0,MATCH(\"" + name + "\",'" + tab + "'!$1:$1,0))"; };
  var C = function (n) { return c('Contacts', n); };
  var A = function (n) { return c('Tasks & activities', n); };
  var D = function (n) { return c('Deals', n); };
  var S = function (n) { return c('Schools', n); };
  var week = 'TEXT(TODAY()-6,"yyyy-mm-dd")';
  var metrics = [
    ['Contacts', '=COUNTIFS(' + C('ID') + ',"<>",' + C('Deleted at') + ',"")'],
    ['New contacts, last 7 days', '=SUMPRODUCT((LEFT(' + C('Created at') + ',10)>=' + week + ')*(' + C('Deleted at') + '=""))'],
    ['Verified contacts', '=COUNTIFS(' + C('Verified at') + ',"<>",' + C('Deleted at') + ',"")'],
    ['Schools', '=COUNTIFS(' + S('ID') + ',"<>",' + S('Deleted at') + ',"")'],
    ['Open deals', '=COUNTIFS(' + D('ID') + ',"<>",' + D('Closed at') + ',"",' + D('Deleted at') + ',"")'],
    ['Open pipeline (₹)', '=SUMIFS(' + D('Amount inr') + ',' + D('Closed at') + ',"",' + D('Deleted at') + ',"")'],
    ['Deals closed this month', '=SUMPRODUCT((LEFT(' + D('Closed at') + ',7)=TEXT(TODAY(),"yyyy-mm"))*(' + D('Deleted at') + '=""))'],
    ['Open tasks (pending follow-ups)', '=SUMPRODUCT((' + A('Type') + '="task")*(' + A('Status') + '<>"done")*(' + A('Deleted at') + '=""))'],
    ['Overdue tasks', '=SUMPRODUCT((' + A('Type') + '="task")*(' + A('Status') + '<>"done")*(' + A('Deleted at') + '="")*(' + A('Due at') + '<>"")*(' + A('Due at') + '<TEXT(NOW(),"yyyy-mm-dd hh:mm:ss")))'],
    ['Completed tasks', '=SUMPRODUCT((' + A('Type') + '="task")*(' + A('Status') + '="done")*(' + A('Deleted at') + '=""))'],
    ['Calls, emails, WhatsApp, LinkedIn & meetings, last 7 days', '=SUMPRODUCT((' + A('Type') + '<>"task")*(' + A('Type') + '<>"note")*(LEFT(' + A('Occurred at') + ',10)>=' + week + ')*(' + A('Deleted at') + '=""))'],
  ];
  sh.getRange('A1').setValue('REVHUB · Rev Hub CRM at a glance').setFontSize(16).setFontWeight('bold').setFontColor(HEADER_BG);
  sh.getRange('A2:A3').setValues([['Last live sync'], ['Live sync']]).setFontColor('#64748B');
  sh.getRange('A5:B5').setValues([['Metric', 'Now']]);
  sh.getRange(6, 1, metrics.length, 1).setValues(metrics.map(function (m) { return [m[0]]; }));
  sh.getRange(6, 2, metrics.length, 1).setFormulas(metrics.map(function (m) { return ['=IFERROR(' + m[1].slice(1) + ',"–")']; }));
  sh.getRange(6, 2, metrics.length, 1).setNumberFormat('#,##0').setFontWeight('bold');
  var byStatus = '=IFERROR(QUERY({' + C('Lead status') + ',' + C('Deleted at') + '},"select Col1, count(Col1) where Col2 is null and Col1 is not null group by Col1 order by count(Col1) desc label Col1 \'Lead status\', count(Col1) \'Contacts\'",0),"–")';
  var byStage = '=IFERROR(QUERY({' + C('Lifecycle stage') + ',' + C('Deleted at') + '},"select Col1, count(Col1) where Col2 is null and Col1 is not null group by Col1 order by count(Col1) desc label Col1 \'Lifecycle stage\', count(Col1) \'Contacts\'",0),"–")';
  var recent = '=IFERROR(QUERY({' + A('Occurred at') + ',' + A('Type') + ',' + A('Subject') + ',' + A('Deleted at') + '},"select Col1, Col2, Col3 where Col4 is null and Col2 is not null and Col1 <> \'Occurred at\' order by Col1 desc limit 10 label Col1 \'When\', Col2 \'Type\', Col3 \'Subject\'",0),"–")';
  sh.getRange('D5').setFormula(byStatus);
  sh.getRange('G5').setFormula(byStage);
  sh.getRange('A' + (8 + metrics.length)).setValue('Recent activity').setFontWeight('bold');
  sh.getRange('A' + (9 + metrics.length)).setFormula(recent);
  [sh.getRange('A5:B5'), sh.getRange('D5:E5'), sh.getRange('G5:H5'), sh.getRange('A' + (9 + metrics.length) + ':C' + (9 + metrics.length))].forEach(function (r) {
    r.setFontWeight('bold').setBackground(HEADER_BG).setFontColor(HEADER_INK);
  });
  sh.setColumnWidth(1, 360); sh.setColumnWidth(2, 120); sh.setColumnWidth(3, 320);
  sh.setColumnWidth(4, 170); sh.setColumnWidth(5, 90); sh.setColumnWidth(7, 170); sh.setColumnWidth(8, 90);
  sh.setHiddenGridlines(true);
  var p = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET)[0] || sh.protect();
  p.setDescription('Built by REVHUB from the other tabs.').setWarningOnly(true);
  dashboardStatus_(PropertiesService.getScriptProperties());
}

function dashboardStatus_(props) {
  var sh = sheet_().getSheetByName(DASHBOARD_TAB);
  if (!sh) return;
  var last = props.getProperty('LAST_SYNC_OK');
  var on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'liveSync'; });
  var fails = Number(props.getProperty('SYNC_FAILS') || '0');
  sh.getRange('B2:B3').setValues([
    [last ? Utilities.formatDate(new Date(last), TIME_ZONE, 'yyyy-MM-dd HH:mm:ss') : 'not yet'],
    [!on ? 'Off (nightly rebuild only)' : fails ? 'Failing (' + fails + ' tries in a row): see Sync log' : 'On · every minute, ' + SYNC_FROM_HOUR + ':00–' + SYNC_TO_HOUR + ':00 India time'],
  ]);
}
