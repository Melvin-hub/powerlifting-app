/**
 * Passerelle entre l'appli et le Google Sheet du coach.
 * À déployer depuis le compte Google qui a les droits d'édition sur le Sheet.
 * Nécessite le fichier Parser.gs = copie exacte de app/js/pl-core.js.
 * Propriété de script obligatoire : TOKEN (code secret saisi dans l'appli).
 */

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = handle_(req);
  } catch (err) {
    out = { ok: false, error: 'server', message: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, service: 'powerlifting' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function handle_(req) {
  var token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || req.token !== token) return { ok: false, error: 'auth' };

  var ss;
  try { ss = SpreadsheetApp.openById(req.spreadsheetId); }
  catch (err) { return { ok: false, error: 'spreadsheet', message: String(err && err.message || err) }; }

  if (req.action === 'listSheets') {
    return { ok: true, sheets: ss.getSheets().map(function (s) { return s.getName(); }) };
  }

  var sheet = ss.getSheetByName(req.sheetName);
  if (!sheet) return { ok: false, error: 'sheet' };

  if (req.action === 'readSheet') return { ok: true, grid: readGrid_(sheet), merges: readMerges_(sheet) };
  if (req.action === 'writeEntries') return { ok: true, results: writeEntries_(sheet, req.entries || []) };
  return { ok: false, error: 'action' };
}

function readGrid_(sheet) { return sheet.getDataRange().getDisplayValues(); }

function readMerges_(sheet) {
  return sheet.getDataRange().getMergedRanges().map(function (m) {
    return { r: m.getRow() - 1, c: m.getColumn() - 1, h: m.getNumRows(), w: m.getNumColumns() };
  });
}

function same_(a, b) {
  var n = function (x) { return String(x == null ? '' : x).trim().replace(/\./g, ','); };
  return n(a) === n(b);
}

var WRITABLE_ = { rpeActual: true, remark: true, pain: true, form: true };

function writeEntries_(sheet, entries) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    // Relecture à chaque lot : la cellule est retrouvée par ses libellés,
    // même si le coach a inséré ou supprimé des lignes depuis la lecture.
    var program = PL.parseProgram(readGrid_(sheet), readMerges_(sheet));
    var results = entries.map(function (en) {
      var t = en.target || {};
      if (!WRITABLE_[t.field]) return { status: 'notfound' };
      var pos = PL.findCell(program, t);
      if (!pos) return { status: 'notfound' };
      var range = sheet.getRange(pos.row + 1, pos.col + 1);
      var current = range.getDisplayValue();
      if (!same_(current, en.expected)) return { status: 'conflict', current: current };
      var v = String(en.value == null ? '' : en.value);
      // Une valeur numérique seule (ex. "8,5") est écrite comme nombre pour rester exploitable par le coach.
      var n = PL.num(v);
      range.setValue(n != null && (t.field === 'pain' || t.field === 'form' || v.indexOf('/') < 0 && t.field === 'rpeActual') ? n : v);
      return { status: 'ok' };
    });
    SpreadsheetApp.flush();
    return results;
  } finally {
    lock.releaseLock();
  }
}
