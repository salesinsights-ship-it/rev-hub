// Runs ops/backup/google-sheet/Code.gs in Node against a local Rev Hub API, with an in-memory stand-in for the
// Google services it uses. Exposes the script's functions and the fake spreadsheet for checks.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

export function load({ base, key }) {
  const sheets = new Map();
  const props = new Map();
  const triggers = [];
  const mails = [];
  const files = [];

  function makeSheet(name) {
    const cells = []; // cells[r][c], 0-based
    let maxRows = 1000, maxCols = 26, filter = null, frozen = 0, cf = [], protections = [];
    const get = (r, c) => (cells[r] && cells[r][c] !== undefined ? cells[r][c] : '');
    const set = (r, c, v) => { (cells[r] ||= [])[c] = v; };
    const lastRow = () => { for (let r = cells.length - 1; r >= 0; r--) if (cells[r] && cells[r].some((v) => v !== '' && v !== undefined)) return r + 1; return 0; };
    const lastCol = () => { let m = 0; cells.forEach((row) => row && row.forEach((v, c) => { if (v !== '' && v !== undefined) m = Math.max(m, c + 1); })); return m; };
    const colNum = (l) => l.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    function range(r, c, nr = 1, nc = 1) {
      if (typeof r === 'string') {
        const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d*))?$/.exec(r);
        const c1 = colNum(m[1]), r1 = Number(m[2]);
        const c2 = m[3] ? colNum(m[3]) : c1, r2 = m[4] ? Number(m[4]) : m[3] ? maxRows : r1;
        return range(r1, c1, r2 - r1 + 1, c2 - c1 + 1);
      }
      if (r + nr - 1 > maxRows || c + nc - 1 > maxCols) throw new Error(`range ${r},${c},${nr},${nc} outside ${maxRows}x${maxCols} on ${name}`);
      const rg = {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => get(r - 1 + i, c - 1 + j))),
        getDisplayValues: () => rg.getValues().map((row) => row.map(String)),
        setValues(v) {
          if (v.length !== nr || v.some((row) => row.length !== nc)) throw new Error(`setValues size ${v.length}x${v[0]?.length} vs ${nr}x${nc}`);
          v.forEach((row, i) => row.forEach((x, j) => set(r - 1 + i, c - 1 + j, typeof x === 'string' && x.startsWith("'") ? x.slice(1) : x)));
          return rg;
        },
        setValue(x) { set(r - 1, c - 1, x); return rg; },
        setFormula(f) { set(r - 1, c - 1, f); return rg; },
        setFormulas(f) { return rg.setValues(f); },
        createFilter() { filter = { r, c, nr, nc, remove() { filter = null; } }; return filter; },
      };
      for (const m of ['setNumberFormat', 'setFontWeight', 'setBackground', 'setFontColor', 'setWrap', 'setFontSize']) rg[m] = () => rg;
      return rg;
    }
    const sh = {
      name, cells,
      getName: () => name,
      getRange: range,
      getLastRow: lastRow, getLastColumn: lastCol,
      getMaxRows: () => maxRows, getMaxColumns: () => maxCols,
      insertRowsAfter: (_, n) => { maxRows += n; },
      insertColumnsAfter: (_, n) => { maxCols += n; },
      insertRowAfter: (after) => { cells.splice(after, 0, []); maxRows += 1; },
      deleteRows: (start, n) => { cells.splice(start - 1, n); maxRows -= n; },
      clearContents: () => { cells.length = 0; },
      clear: () => { cells.length = 0; },
      setFrozenRows: (n) => { frozen = n; }, setFrozenColumns: () => {},
      getFilter: () => filter,
      setConditionalFormatRules: (x) => { cf = x; },
      getConditionalFormatRules: () => cf,
      getProtections: () => protections,
      protect: () => { const p = { setDescription: () => p, setWarningOnly: () => p }; protections.push(p); return p; },
      setColumnWidth: () => {}, setHiddenGridlines: () => {},
      filterInfo: () => filter, frozen: () => frozen,
    };
    return sh;
  }

  const ss = {
    getSheetByName: (n) => sheets.get(n) || null,
    insertSheet: (n) => { const s = makeSheet(n); sheets.set(n, s); return s; },
    getId: () => 'SHEET', getUrl: () => 'https://sheet.example/REVHUB',
  };
  const rule = () => { const b = { whenFormulaSatisfied: () => b, whenTextEqualTo: () => b, setFontColor: () => b, setStrikethrough: () => b, setBackground: () => b, setRanges: () => b, build: () => ({}) }; return b; };

  let online = true;
  const ctx = {
    console, Logger: { log: (m) => ctx.alerts.push(m) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss, openById: () => ss, newConditionalFormatRule: rule,
      ProtectionType: { SHEET: 'SHEET' },
      getUi: () => ({ alert: (m) => ctx.alerts.push(m), prompt: () => ({}), ButtonSet: {}, Button: {}, createMenu() { return this; } }),
    },
    alerts: [],
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    UrlFetchApp: {
      fetch(url, o) {
        if (!online) return { getResponseCode: () => 502, getContentText: () => 'Bad gateway (test: offline)' };
        let out;
        try { out = execFileSync('curl', ['-s', '-w', '\n%{http_code}', '-H', `Authorization: ${o.headers.Authorization}`, url], { maxBuffer: 64 * 1024 * 1024 }).toString(); }
        catch { throw new Error('Address unavailable: ' + url); } // what Apps Script says when nothing answers
        const i = out.lastIndexOf('\n');
        const body = out.slice(0, i), code = Number(out.slice(i + 1));
        return { getResponseCode: () => code, getContentText: () => body };
      },
    },
    Utilities: {
      formatDate(d, tz, f) {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(d).map((x) => [x.type, x.value]));
        const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
        return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second).replace(/^H$/, String(Number(p.hour))).replace(/^u$/, String(wd));
      },
      sleep: () => {},
      newBlob: (s) => ({ s }), gzip: (b) => b, ungzip: (b) => ({ getDataAsString: () => b.s }),
    },
    DriveApp: {
      getFolderById: () => folder, getFoldersByName: () => ({ hasNext: () => true, next: () => folder }), createFolder: () => folder,
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (h) => { const b = { timeBased: () => b, everyMinutes: () => b, everyDays: () => b, atHour: () => b, inTimezone: () => b, create: () => { triggers.push({ getHandlerFunction: () => h }); } }; return b; },
    },
    MailApp: { sendEmail: (to, subj, body) => mails.push({ to, subj, body }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
  };
  const folder = {
    getId: () => 'F', isTrashed: () => false, getFiles: () => ({ hasNext: () => false }),
    createFile: (blob) => { const f = { getUrl: () => 'drive://f', getSize: () => 1024, setDescription: () => {}, getBlob: () => ({ setContentType: () => blob }), getName: () => 'x' }; files.push(f); return f; },
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../../backup/google-sheet/Code.gs', import.meta.url), 'utf8'), ctx);
  props.set('CRM_ADDRESS', base); props.set('BACKUP_KEY', key); props.set('SHEET_ID', 'SHEET');
  return { ctx, sheets, props, triggers, mails, setOnline: (v) => { online = v; } };
}
