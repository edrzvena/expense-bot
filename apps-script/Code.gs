/**
 * expense-bot: expense storage in a Google Sheet.
 *
 * Setup (once):
 *   1. Open the Google Sheet → Extensions → Apps Script → clear the editor, paste this file, save.
 *   2. Project Settings (gear icon) → Script properties → add SECRET = random string, 16+ characters.
 *      Put the same value in SHEETS_SECRET in the bot's .env.
 *   3. Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone → Deploy.
 *      Copy the URL ending in /exec into SHEETS_WEBAPP_URL in the bot's .env.
 *   4. After changing this file: Deploy → Manage deployments → edit → Version: New version.
 *
 * Anyone can reach the web app URL, so every request must carry the SECRET.
 * Every action requires a userId and only touches that user's rows.
 */

var SHEET_NAME = 'expenses';
var HEADER = ['id', 'user_id', 'description', 'amount_idr', 'category', 'spent_on', 'created_at', 'deleted_at'];
var MAX_ROWS = 5000;
var MAX_ITEMS = 100;
var TZ = 'Asia/Jakarta';
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function doPost(e) {
  var result;
  try {
    result = { ok: true, data: handle_(parseBody_(e)) };
  } catch (err) {
    var message = err && err.message ? err.message : String(err);
    result = { ok: false, error: err && err.known ? message : 'internal: ' + message };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(req) {
  var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
  if (!secret || typeof req.secret !== 'string' || req.secret !== secret) throw known_('unauthorized');

  var userId = req.userId;
  if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
    throw badRequest_('userId must be a positive integer');
  }

  switch (req.action) {
    case 'insert':
      return insert_(userId, req.items);
    case 'listBetween':
      return listBetween_(userId, req.from, req.to, req.category);
    case 'listRecent':
      return listRecent_(userId, req.limit);
    case 'deleteLast':
      return deleteLast_(userId);
    default:
      throw badRequest_('unknown action');
  }
}

function insert_(userId, items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    throw badRequest_('items must contain 1-' + MAX_ITEMS + ' entries');
  }
  items.forEach(validateItem_);

  return withLock_(function () {
    var sheet = getSheet_();
    var maxId = readRows_(sheet).reduce(function (max, r) {
      return Math.max(max, r.id);
    }, 0);
    var props = PropertiesService.getScriptProperties();
    var nextId = Math.max(Number(props.getProperty('NEXT_ID')) || 1, maxId + 1);
    var createdAt = new Date().toISOString();

    var saved = items.map(function (item, i) {
      return {
        id: nextId + i,
        userId: userId,
        description: item.description,
        amountIdr: item.amountIdr,
        category: item.category,
        spentOn: item.spentOn,
        createdAt: createdAt,
      };
    });
    var values = saved.map(function (e) {
      return [e.id, e.userId, escapeFormula_(e.description), e.amountIdr, e.category, e.spentOn, e.createdAt, ''];
    });
    var start = sheet.getLastRow() + 1;
    ensureRows_(sheet, start + values.length - 1);
    // Plain-text format per new row: the column format set at tab creation only covers rows that existed then.
    sheet.getRange(start, 3, values.length, 1).setNumberFormat('@');
    sheet.getRange(start, 6, values.length, 3).setNumberFormat('@');
    sheet.getRange(start, 1, values.length, HEADER.length).setValues(values);
    props.setProperty('NEXT_ID', String(nextId + saved.length));
    return saved;
  });
}

function listBetween_(userId, from, to, category) {
  if (!isDate_(from) || !isDate_(to)) throw badRequest_('from/to must be YYYY-MM-DD');
  if (category !== undefined && category !== null && typeof category !== 'string') {
    throw badRequest_('category must be text');
  }
  return activeRows_(userId)
    .filter(function (r) {
      return r.spentOn >= from && r.spentOn <= to && (!category || r.category === category);
    })
    .sort(function (a, b) {
      if (a.spentOn !== b.spentOn) return a.spentOn < b.spentOn ? 1 : -1;
      return b.id - a.id;
    })
    .slice(0, MAX_ROWS)
    .map(toExpense_);
}

function listRecent_(userId, limit) {
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0) {
    throw badRequest_('limit must be a positive integer');
  }
  return activeRows_(userId).sort(byIdDesc_).slice(0, Math.min(limit, MAX_ROWS)).map(toExpense_);
}

function deleteLast_(userId) {
  return withLock_(function () {
    var sheet = getSheet_();
    var last = readRows_(sheet)
      .filter(function (r) {
        return r.userId === userId && !r.deleted;
      })
      .sort(byIdDesc_)[0];
    if (!last) return null;
    sheet.getRange(last.sheetRow, HEADER.length).setValue(new Date().toISOString());
    return toExpense_(last);
  });
}

// --- helpers ---

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    // Plain text so Sheets does not auto-convert dates/descriptions.
    sheet.getRange('C:C').setNumberFormat('@');
    sheet.getRange('F:H').setNumberFormat('@');
    sheet.getRange(1, 1, 1, HEADER.length).setValues([HEADER]);
  }
  return sheet;
}

/** Reads every row as a normalized object. Rows without an id (blank) are skipped. */
function readRows_(sheet) {
  var values = sheet.getDataRange().getValues();
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var v = values[i];
    var id = Number(v[0]);
    if (!id) continue;
    rows.push({
      sheetRow: i + 1,
      id: id,
      userId: Number(v[1]),
      description: String(v[2]),
      amountIdr: Number(v[3]),
      category: String(v[4]),
      spentOn: toDateText_(v[5]),
      createdAt: isDateObject_(v[6]) ? v[6].toISOString() : String(v[6]),
      deleted: v[7] !== '' && v[7] !== null && v[7] !== undefined,
    });
  }
  return rows;
}

function activeRows_(userId) {
  return readRows_(getSheet_()).filter(function (r) {
    return r.userId === userId && !r.deleted;
  });
}

function toExpense_(r) {
  return {
    id: r.id,
    userId: r.userId,
    description: r.description,
    amountIdr: r.amountIdr,
    category: r.category,
    spentOn: r.spentOn,
    createdAt: r.createdAt,
  };
}

function validateItem_(item) {
  if (!item || typeof item !== 'object') throw badRequest_('invalid item');
  if (typeof item.description !== 'string' || item.description.length < 1 || item.description.length > 200) {
    throw badRequest_('description must be 1-200 characters');
  }
  if (typeof item.amountIdr !== 'number' || !Number.isSafeInteger(item.amountIdr) || item.amountIdr <= 0) {
    throw badRequest_('amountIdr must be a positive integer');
  }
  if (typeof item.category !== 'string' || !item.category) throw badRequest_('category is required');
  if (!isDate_(item.spentOn)) throw badRequest_('spentOn must be YYYY-MM-DD');
}

/** Sheets treats text starting with = + - @ as a formula; a leading apostrophe keeps it text. */
function escapeFormula_(text) {
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function toDateText_(value) {
  return isDateObject_(value) ? Utilities.formatDate(value, TZ, 'yyyy-MM-dd') : String(value);
}

// Not `instanceof Date`: cell values may come from another realm.
function isDateObject_(value) {
  return Object.prototype.toString.call(value) === '[object Date]';
}

function isDate_(value) {
  return typeof value === 'string' && DATE_RE.test(value);
}

function byIdDesc_(a, b) {
  return b.id - a.id;
}

/** getRange does not add rows; a new tab only has 1000 rows. */
function ensureRows_(sheet, lastRowNeeded) {
  var max = sheet.getMaxRows();
  if (lastRowNeeded > max) sheet.insertRowsAfter(max, lastRowNeeded - max);
}

// At most 5 seconds so the script still answers before the bot gives up (15-second timeout).
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function parseBody_(e) {
  var body;
  try {
    body = JSON.parse(e && e.postData ? e.postData.contents : '');
  } catch (_err) {
    throw badRequest_('body is not JSON');
  }
  if (!body || typeof body !== 'object') throw badRequest_('body must be a JSON object');
  return body;
}

function known_(message) {
  var err = new Error(message);
  err.known = true;
  return err;
}

function badRequest_(detail) {
  return known_('bad_request: ' + detail);
}
