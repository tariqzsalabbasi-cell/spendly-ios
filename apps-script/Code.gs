/**
 * Spendly (iPhone) – data API.
 *
 * Lives inside the "Spendly iPhone" Google Sheet (Extensions › Apps Script),
 * so there is no separate script file in Drive.
 *
 *  - The iPhone Shortcut posts every bank SMS here (action "sms").
 *  - The app reads everything with action "load" and saves settings,
 *    "counts as spending" choices and checklist ticks.
 *  - Messages the reader doesn't understand go to the "Unread SMS" tab,
 *    so new bank formats can be added later without losing anything.
 *  - Never deletes rows. Every write is serialised with LockService.
 */

var API_VERSION = 1;
var TABS = {
  tx: 'Transactions',
  unread: 'Unread SMS',
  settings: 'Settings'
};
var TX_FIELDS = ['ID', 'Received', 'Date', 'Time', 'Bank', 'Account', 'Ref', 'Kind', 'Direction',
  'Amount', 'Balance', 'Merchant', 'Spending', 'Raw'];

/* ---------- one-time setup: run this once from the editor ---------- */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('API_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('API_TOKEN', token);
  }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureTab_(ss, TABS.tx, TX_FIELDS);
  ensureTab_(ss, TABS.unread, ['Received', 'Sender', 'Text']);
  ensureTab_(ss, TABS.settings, ['Key', 'Value']);
  var first = ss.getSheetByName('Sheet1');
  if (first && first.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(first);
  Logger.log('YOUR APP TOKEN (copy this into the app and the Shortcut): ' + token);
  return token;
}

function ensureTab_(ss, name, headers) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

/* ---------- HTTP ---------- */
function doGet(e) { return handle_(e && e.parameter ? e.parameter : {}); }

function doPost(e) {
  var body = {};
  var raw = (e && e.postData && e.postData.contents) || '';
  try { body = JSON.parse(raw || '{}'); } catch (err) {
    // Shortcuts may send form fields instead of JSON.
    body = (e && e.parameter) || {};
  }
  return handle_(body);
}

function handle_(req) {
  try {
    var expected = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
    if (!expected) return json_({ ok: false, error: 'Server not set up. Run setup() in Apps Script.' });
    if (!req.token || String(req.token) !== expected) return json_({ ok: false, error: 'Invalid token', code: 'AUTH' });

    var action = req.action || 'load';
    if (action === 'ping') return json_({ ok: true, version: API_VERSION });
    if (action === 'load') return json_(load_());

    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var out;
      if (action === 'sms') out = ingestSms_(String(req.sender || ''), String(req.text || ''), req.received);
      else if (action === 'batch') out = batch_(req.ops || []);
      else return json_({ ok: false, error: 'Unknown action' });
      SpreadsheetApp.flush();
      return json_(out);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- settings ---------- */
function readSettings_(ss) {
  var sh = ss.getSheetByName(TABS.settings);
  var out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
    if (!r[0]) return;
    try { out[r[0]] = JSON.parse(r[1]); } catch (e) { out[r[0]] = r[1]; }
  });
  return out;
}

function writeSetting_(ss, key, value) {
  var sh = ss.getSheetByName(TABS.settings);
  var n = sh.getLastRow();
  var keys = n > 1 ? sh.getRange(2, 1, n - 1, 1).getValues() : [];
  for (var i = 0; i < keys.length; i++) {
    if (keys[i][0] === key) { sh.getRange(i + 2, 2).setValue(JSON.stringify(value)); return; }
  }
  sh.appendRow([key, JSON.stringify(value)]);
}

/* ---------- load ---------- */
function load_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(TABS.tx);
  var tx = [];
  if (sh && sh.getLastRow() > 1) {
    var vals = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
    var h = vals[0].map(String);
    for (var i = 1; i < vals.length; i++) {
      var o = {};
      h.forEach(function (k, j) { o[k] = vals[i][j]; });
      if (!o.ID) continue;
      tx.push({
        id: String(o.ID), received: String(o.Received), date: dateStr_(o.Date), time: timeStr_(o.Time),
        bank: o.Bank, account: String(o.Account), ref: String(o.Ref || ''), kind: o.Kind, dir: o.Direction,
        amount: Number(o.Amount) || 0, balance: o.Balance === '' ? null : Number(o.Balance),
        merchant: o.Merchant || '', spending: o.Spending === '' ? null : o.Spending === true || o.Spending === 'TRUE'
      });
    }
  }
  var unread = 0;
  var us = ss.getSheetByName(TABS.unread);
  if (us) unread = Math.max(0, us.getLastRow() - 1);
  return { ok: true, version: API_VERSION, transactions: tx, settings: readSettings_(ss), unread: unread };
}

function dateStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return String(v || '');
}
function timeStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'HH:mm');
  return String(v || '');
}

/* ---------- app edits ---------- */
function batch_(ops) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var results = [];
  ops.forEach(function (op) {
    try {
      if (op.type === 'setting') writeSetting_(ss, String(op.key), op.value);
      else if (op.type === 'spending') setSpending_(ss, String(op.id), op.value);
      else throw new Error('Unknown change ' + op.type);
      results.push({ id: op.opId, ok: true });
    } catch (e) {
      results.push({ id: op.opId, ok: false, error: String(e.message || e) });
    }
  });
  var state = load_();
  state.results = results;
  return state;
}

function setSpending_(ss, id, value) {
  var sh = ss.getSheetByName(TABS.tx);
  var ids = sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), 1).getValues();
  var col = TX_FIELDS.indexOf('Spending') + 1;
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === id) {
      sh.getRange(i + 2, col).setValue(value === null ? '' : !!value);
      return;
    }
  }
  throw new Error('Transaction not found');
}

/* ---------- SMS ---------- */
function ingestSms_(sender, text, received) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var now = received ? new Date(received) : new Date();
  if (isNaN(now.getTime())) now = new Date();
  var id = hash_(sender.trim().toLowerCase() + '|' + text.replace(/\s+/g, ' ').trim());
  var sh = ss.getSheetByName(TABS.tx);
  if (sh.getLastRow() > 1) {
    var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) return { ok: true, duplicate: true };
  }
  var p = parseSms(text, sender, now);
  if (!p) {
    ss.getSheetByName(TABS.unread).appendRow([now.toISOString(), sender, text]);
    return { ok: true, recognised: false };
  }
  var row = {
    ID: id, Received: now.toISOString(), Date: p.date, Time: p.time, Bank: p.bank, Account: p.account,
    Ref: p.ref || '', Kind: p.kind, Direction: p.dir, Amount: p.amount,
    Balance: p.balance == null ? '' : p.balance, Merchant: p.merchant || '', Spending: '', Raw: text
  };
  sh.appendRow(TX_FIELDS.map(function (k) { return row[k]; }));
  // Keep dates/times as plain text so Sheets doesn't reformat them.
  var r = sh.getLastRow();
  sh.getRange(r, 3, 1, 2).setNumberFormat('@').setValues([[p.date, p.time]]);
  return { ok: true, recognised: true, kind: p.kind, amount: p.amount };
}

function hash_(s) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return d.slice(0, 10).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

/* =====================================================================
 * SMS reader. Pure JavaScript (no Google services) so it can be tested.
 * Returns {bank, account, ref, kind, dir, amount, balance, merchant,
 *          date 'yyyy-mm-dd', time 'HH:mm'} or null.
 * kind: purchase | transfer_out | transfer_in | card_payment | debit | credit
 * ===================================================================== */
var MONEY_ = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,3})?|\\d+(?:\\.\\d{1,3})?)';
var MONTHS_ = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

function money_(s) { return Math.round(parseFloat(String(s).replace(/,/g, '')) * 1000) / 1000; }
function p2_(n) { return (n < 10 ? '0' : '') + n; }
function ymd_(y, m, d) { y = +y; if (y < 100) y += 2000; return y + '-' + p2_(+m) + '-' + p2_(+d); }
function slashDate_(s) { var a = s.split('/'); return ymd_(a[2], a[1], a[0]); }
function inferYear_(month, day, now) {
  var y = now.getFullYear();
  // A December message read in early January belongs to last year.
  if (month > now.getMonth() + 2) y -= 1;
  return ymd_(y, month, day);
}
function bankOf_(sender, text) {
  var s = (sender + ' ' + text).toUpperCase();
  if (/BBK/.test(s) || /17207777/.test(s)) return 'BBK';
  if (/NBK/.test(s) || /17155555/.test(s)) return 'NBK';
  if (/\bILA/.test(s)) return 'ILA';
  return (sender || 'Bank').trim().toUpperCase();
}
function tail_(id) {
  // Last 4 digits of a card/account/IBAN, masked parts ignored.
  var d = String(id).replace(/[^0-9]/g, '');
  var m = String(id).match(/(\d+)\W*$/);
  var last = m ? m[1] : d;
  return last.length > 4 ? last.slice(-4) : last;
}

function parseSms(text, sender, now) {
  now = now || new Date();
  var t = String(text || '').replace(/\s+/g, ' ').trim();
  var m;

  /* ---- ila (same wording as the Android Spendly) ---- */
  m = t.match(new RegExp('^(?:Success!\\s*)?Purchase at (.+) using card \\*+(\\d{4}) for BHD ' + MONEY_ + ' on (\\d{2}/\\d{2}/\\d{4}) (\\d{2}:\\d{2}) debited from (.+?) Balance BHD ' + MONEY_ + '(?: Enquiry \\S+)?$', 'i'));
  if (m) return { bank: 'ILA', account: 'ILA', ref: 'card ' + m[2], kind: 'purchase', dir: 'out', amount: money_(m[3]), balance: money_(m[7]), merchant: m[1].trim(), date: slashDate_(m[4]), time: m[5] };
  m = t.match(new RegExp('^Success! Fawri\\+ transfer of BHD ' + MONEY_ + ' to IBAN \\*+(\\d{4}) is completed on (\\d{2}/\\d{2}/\\d{4}) (\\d{2}:\\d{2}) Ref (\\S+) Balance BHD ' + MONEY_, 'i'));
  if (m) return { bank: 'ILA', account: 'ILA', ref: 'to IBAN ' + m[2], kind: 'transfer_out', dir: 'out', amount: money_(m[1]), balance: money_(m[6]), merchant: 'Transfer to …' + m[2], date: slashDate_(m[3]), time: m[4] };
  m = t.match(new RegExp('^Success! Fawri\\+ transfer of BHD ' + MONEY_ + ' from IBAN \\*+(\\d{4}) credited to (.+?) on (\\d{2}/\\d{2}/\\d{4}) (\\d{2}:\\d{2}) Ref (\\S+) Balance BHD ' + MONEY_, 'i'));
  if (m) return { bank: 'ILA', account: 'ILA', ref: 'from IBAN ' + m[2], kind: 'transfer_in', dir: 'in', amount: money_(m[1]), balance: money_(m[7]), merchant: 'Transfer from …' + m[2], date: slashDate_(m[4]), time: m[5] };

  /* ---- BBK account credited / debited (IBAN wording) ---- */
  m = t.match(new RegExp('^Your (?:account|A/C) (\\S+) (?:was|has been) (credited|debited) (?:by|with) BHD ?' + MONEY_ + '(?: (?:from|to) (\\S+))?(?: for (.+?))? on (\\d{2}/\\d{2}/\\d{2,4}) (\\d{2}:\\d{2})', 'i'));
  if (m) {
    var inn = /credited/i.test(m[2]);
    var other = m[4] ? tail_(m[4]) : '';
    var bal = t.match(new RegExp('bal(?:ance)?\\.?:? BHD ?' + MONEY_, 'i'));
    var what = (m[5] || '').replace(/\s*\/.*$/, '').trim();
    return {
      bank: bankOf_(sender, t), account: tail_(m[1]), ref: other ? (inn ? 'from …' : 'to …') + other : '',
      kind: inn ? 'transfer_in' : 'transfer_out', dir: inn ? 'in' : 'out', amount: money_(m[3]),
      balance: bal ? money_(bal[1]) : null,
      merchant: (inn ? 'From ' : 'To ') + (other ? '…' + other : what || 'account'),
      date: slashDate_(m[6]), time: m[7]
    };
  }

  /* ---- BBK debit card: "...BBK CARD ending in 6579 for BHD 2.800 at X on DEC 17, 11:07 . A/C bal BHD 425.063" ---- */
  m = t.match(new RegExp('^Thank you for using (.*?)CARD ending (?:in )?(\\d{4}) for BHD ?' + MONEY_ + ' at (.+?) on ([A-Z]{3}) (\\d{1,2}),? (\\d{2}:\\d{2})', 'i'));
  if (m) {
    var b1 = t.match(new RegExp('bal(?:ance)?\\.?:? BHD ?' + MONEY_, 'i'));
    return {
      bank: bankOf_(sender, t), account: 'card ' + m[2], ref: 'card ' + m[2], kind: 'purchase', dir: 'out',
      amount: money_(m[3]), balance: b1 ? money_(b1[1]) : null, merchant: m[4].trim(),
      date: inferYear_(MONTHS_[m[5].toUpperCase()], +m[6], now), time: m[7]
    };
  }

  /* ---- NBK credit card: "...credit card 4285XXX6442 for BHD 155.000 at X on 15/12/2026 16:22. Available balance: BHD 1,752.248" ---- */
  m = t.match(new RegExp('^Thank you for using (?:your )?(credit|debit|prepaid)? ?card (\\S+?) for BHD ?' + MONEY_ + ' at (.+?) on (\\d{2}/\\d{2}/\\d{2,4}) (\\d{2}:\\d{2})', 'i'));
  if (m) {
    var b2 = t.match(new RegExp('(?:available )?bal(?:ance)?\\.?:? BHD ?' + MONEY_, 'i'));
    return {
      bank: bankOf_(sender, t), account: 'card ' + tail_(m[2]), ref: (m[1] ? m[1].toLowerCase() + ' ' : '') + 'card',
      kind: 'purchase', dir: 'out', amount: money_(m[3]), balance: b2 ? money_(b2[1]) : null,
      merchant: m[4].trim(), date: slashDate_(m[5]), time: m[6]
    };
  }

  /* ---- best-effort reader for wordings we haven't seen yet ---- */
  return guess_(t, sender, now);
}

function guess_(t, sender, now) {
  var amt = t.match(new RegExp('(?:BHD|BD)\\s?' + MONEY_, 'i'));
  if (!amt) return null;
  var low = t.toLowerCase();
  if (/\b(otp|one[- ]time|password|verification|code is)\b/.test(low)) return null;
  var isIn = /\b(credited|received|deposit(ed)?|refund(ed)?|reversal|payment (?:of .* )?(?:has been )?received)\b/.test(low);
  var isOut = /\b(debited|purchase|spent|using|paid|withdrawn|withdrawal|transfer(?:red)? to|sent)\b/.test(low);
  if (!isIn && !isOut) return null;
  if (isIn && isOut) isIn = /\b(credited to your|received|refund)/.test(low);
  var cardPay = isIn && /card/.test(low) && /payment/.test(low);

  var acc = t.match(/(?:card|account|a\/c|acc\.?)\s*(?:no\.?\s*)?(?:ending(?: in| with)?|#|no\.?)?\s*([0-9X*x]{4,})/i);
  var account = acc ? tail_(acc[1]) : 'main';
  if (acc && /card/i.test(acc[0])) account = 'card ' + account;

  var bal = t.match(new RegExp('(?:avail(?:able)?\\.? )?bal(?:ance)?\\.?\\s*(?:is)?:?\\s*(?:BHD|BD)\\s?' + MONEY_, 'i'));
  var date = null, time = '';
  var d1 = t.match(/(\d{2})[\/-](\d{2})[\/-](\d{2,4})/);
  if (d1) date = ymd_(d1[3], d1[2], d1[1]);
  else {
    var d2 = t.match(/\b(\d{1,2})[- ]?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[a-z]*\b/i) ||
      t.match(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[a-z]* (\d{1,2})\b/i);
    if (d2) {
      var mon = isNaN(+d2[1]) ? d2[1] : d2[2], day = isNaN(+d2[1]) ? d2[2] : d2[1];
      date = inferYear_(MONTHS_[mon.slice(0, 3).toUpperCase()], +day, now);
    }
  }
  if (!date) date = ymd_(now.getFullYear(), now.getMonth() + 1, now.getDate());
  var tm = t.match(/\b(\d{1,2}):(\d{2})\b/);
  if (tm) time = p2_(+tm[1]) + ':' + tm[2];
  var at = t.match(/\bat (.+?)(?: on | for |\.|,|$)/i);
  var merchant = at && !/^\d/.test(at[1]) ? at[1].trim() : (isIn ? 'Money in' : 'Payment');
  var kind = cardPay ? 'card_payment' : isIn ? 'credit' : (/purchase|using|at /.test(low) ? 'purchase' : (/transfer/.test(low) ? 'transfer_out' : 'debit'));
  return {
    bank: bankOf_(sender, t), account: account, ref: 'auto-read', kind: kind, dir: isIn ? 'in' : 'out',
    amount: money_(amt[1]), balance: bal ? money_(bal[1]) : null, merchant: merchant, date: date, time: time
  };
}

/* Lets the tests load this file in Node. */
if (typeof module !== 'undefined') module.exports = { parseSms: parseSms };
