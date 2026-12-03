/**
 * Rev Hub nightly backup to Google Drive and this Google Sheet.
 * Setup and restore: docs/google-sheet-backup.md in the suraasa-crm repository.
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

// ---- Menu --------------------------------------------------------------------------------------------------------

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Rev Hub backup')
    .addItem('Set up (first time)', 'setUp')
    .addItem('Back up now', 'backUpNow')
    .addSeparator()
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
    : 'Set up, but the first backup failed: ' + result.error + '\n\nCheck the key, then use Rev Hub backup → Back up now.');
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
  if (askForKey_(ui, PropertiesService.getScriptProperties(), 'Change the backup key')) ui.alert('Saved. Use Rev Hub backup → Back up now to check it.');
}

function askForKey_(ui, props, title) {
  var key = ui.prompt(title, 'Paste the backup key (the BACKUP_KEY value from Vercel, project "api"). It is stored only in this script.', ui.ButtonSet.OK_CANCEL);
  if (key.getSelectedButton() !== ui.Button.OK) return false;
  var k = key.getResponseText().trim();
  if (/^https?:\/\//i.test(k)) { ui.alert('That is a web address. Paste the backup key instead: the long string of letters and digits saved as BACKUP_KEY in Vercel.'); return false; }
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
  runBackup_('Nightly');
}

// ---- The backup --------------------------------------------------------------------------------------------------

function runBackup_(how) {
  var started = new Date();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10 * 1000)) return { ok: false, error: 'Another backup is already running' };
  var entry = { started: started, how: how, status: 'Failed', total: 0, perTable: '', file: '', sizeKb: '', notes: '' };
  try {
    var props = PropertiesService.getScriptProperties();
    var base = props.getProperty('CRM_ADDRESS');
    var key = props.getProperty('BACKUP_KEY');
    if (!base || !key) throw new Error('Not set up yet: use Rev Hub backup → Set up (first time)');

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
    var file = folder_().createFile(gz);
    file.setDescription('Rev Hub backup, ' + entry.total + ' rows. Restore: docs/google-sheet-backup.md');
    // Read it back and check it opens, so a broken file is reported tonight and not on the day it is needed.
    var check = JSON.parse(Utilities.ungzip(file.getBlob().setContentType('application/x-gzip')).getDataAsString());
    if (check.format !== 'rev-hub-backup' || Object.keys(check.tables).length !== manifest.tables.length) throw new Error('The saved file did not read back correctly');
    entry.file = file.getUrl();
    entry.sizeKb = Math.round(file.getSize() / 1024);

    // 2. Readable tabs. A problem here is noted but does not undo the Drive file.
    try {
      READABLE_TABS.forEach(function (tab) {
        var t = backup.tables[tab[1]];
        if (t) { var note = writeTab_(tab[0], t.rows); if (note) warnings.push(note); }
      });
    } catch (e) {
      warnings.push('Readable tabs not fully updated: ' + e.message);
    }

    // 3. Old files to the bin.
    var removed = pruneOldFiles_(started);
    if (removed) warnings.push(removed + ' old backup file(s) moved to the Drive bin');

    entry.status = warnings.some(function (w) { return !/moved to the Drive bin/.test(w); }) ? 'Done with warnings' : 'Done';
    entry.notes = warnings.join('; ');
    return { ok: true, total: entry.total };
  } catch (e) {
    entry.status = 'Failed';
    entry.notes = String(e && e.message ? e.message : e);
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
    last = 'HTTP ' + code + ': ' + res.getContentText().slice(0, 300);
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
  var ss = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clearContents();
  var cols = [];
  rows.forEach(function (r) { Object.keys(r).forEach(function (k) { if (cols.indexOf(k) < 0) cols.push(k); }); });
  if (!cols.length) { sh.getRange(1, 1).setValue('No rows in the last backup'); return ''; }
  var note = '';
  var maxRows = Math.floor(MAX_TAB_CELLS / cols.length) - 1;
  var list = rows;
  if (rows.length > maxRows) { list = rows.slice(0, maxRows); note = name + ' tab shows the first ' + maxRows + ' of ' + rows.length + ' rows (the Drive file has all)'; }
  var values = [cols].concat(list.map(function (r) { return cols.map(function (c) { return cell_(r[c]); }); }));
  if (sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
  if (sh.getMaxRows() < values.length) sh.insertRowsAfter(sh.getMaxRows(), values.length - sh.getMaxRows());
  sh.getRange(1, 1, values.length, cols.length).setValues(values);
  sh.getRange(1, 1, 1, cols.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  return note;
}

/** One value as a plain cell: never a formula, never longer than Sheets allows. */
function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return v;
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
  var ss = SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'));
  var sh = ss.getSheetByName(LOG_TAB) || logSheet_();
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
      'The last good backup is still in the Drive folder "' + FOLDER_NAME + '".',
      'Backup log: ' + (ss ? ss.getUrl() : '(open the Rev Hub Backup sheet)'),
    ].join('\n'));
  } catch (err) { /* no mail quota left: the log row still shows the failure */ }
}
