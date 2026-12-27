/* Spendly (iPhone) – money logic, kept free of any page code so it can be tested. */
(function (root) {
  'use strict';

  var CATEGORIES = ['Personal', 'Son', 'Travel', 'Savings', 'Ignore'];
  var BUDGET_CATS = ['Personal', 'Son', 'Travel'];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseIso(s) { var p = String(s).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { var d = parseIso(s); d.setDate(d.getDate() + n); return iso(d); }
  function r3(x) { return Math.round(x * 1000) / 1000; }

  function defaults() {
    return {
      salary: { amount: 0, day: 27, account: 'BBK' },
      accounts: [],
      budgets: { Personal: 0, Son: 0, Travel: 0 },
      checklist: [
        { id: 'zeyad', name: "Zeyad's savings", amount: 100 },
        { id: 'travel', name: 'Travel budget', amount: 100 }
      ],
      ticks: {}
    };
  }

  function withDefaults(s) {
    var d = defaults();
    s = s || {};
    return {
      salary: Object.assign({}, d.salary, s.salary || {}),
      accounts: Array.isArray(s.accounts) ? s.accounts : [],
      budgets: Object.assign({}, d.budgets, s.budgets || {}),
      checklist: Array.isArray(s.checklist) ? s.checklist : d.checklist,
      ticks: s.ticks || {}
    };
  }

  /* ---------- pay day: the 27th, or the Thursday before if it's a Fri/Sat ---------- */
  function payday(year, month0, day) {
    var last = new Date(year, month0 + 1, 0).getDate();
    var d = new Date(year, month0, Math.min(day || 27, last));
    if (d.getDay() === 5) d.setDate(d.getDate() - 1);      // Friday -> Thursday
    else if (d.getDay() === 6) d.setDate(d.getDate() - 2); // Saturday -> Thursday
    return iso(d);
  }

  /* ---------- which account a message belongs to ---------- */
  function txKey(t) { return t.bank + '|' + t.account; }

  function defaultAccountFor(t) {
    var credit = /credit/i.test(t.ref || '');
    if (credit) return { id: t.bank + ' card ' + String(t.account).replace(/^card /, ''), name: t.bank + ' Credit Card', type: 'credit', category: 'Personal' };
    return { id: t.bank, name: t.bank, type: 'account', category: 'Personal' };
  }

  // Returns the full account list: saved ones plus any new ones the messages reveal.
  function resolveAccounts(settings, txs) {
    var list = settings.accounts.map(function (a) { return Object.assign({ keys: [] }, a); });
    var byKey = {}, byId = {};
    list.forEach(function (a) { byId[a.id] = a; a.keys.forEach(function (k) { byKey[k] = a; }); });
    var map = {};
    txs.forEach(function (t) {
      var k = txKey(t);
      var a = byKey[k];
      if (!a) {
        var d = defaultAccountFor(t);
        a = byId[d.id];
        if (!a) { a = Object.assign({ keys: [], isNew: true }, d); list.push(a); byId[a.id] = a; }
        a.keys.push(k); byKey[k] = a;
      }
      map[t.id] = a;
    });
    return { list: list, ofTx: map };
  }

  /* ---------- classification ---------- */
  function countsAsSpending(t, acc) {
    if (acc && (acc.category === 'Savings' || acc.category === 'Ignore')) return false;
    if (t.spending === true || t.spending === false) return t.spending;
    return t.dir === 'out' && (t.kind === 'purchase' || t.kind === 'debit' || t.kind === 'bill');
  }

  function isSalary(t, acc, settings) {
    var s = settings.salary;
    return t.dir === 'in' && acc && acc.id === s.account && s.amount > 0 && t.amount >= s.amount * 0.9;
  }

  // A bill payment that pays off a credit card (same amount, within a day) isn't new spending:
  // the card purchases were already counted.
  function cardPaymentBills(txs) {
    var out = {};
    txs.forEach(function (b) {
      if (b.kind !== 'bill') return;
      var hit = txs.some(function (p) {
        return p.kind === 'card_payment' && Math.abs(p.amount - b.amount) < 0.0005 &&
          Math.abs(daysApart(p.date, b.date)) <= 1;
      });
      if (hit) out[b.id] = true;
    });
    return out;
  }
  function daysApart(a, b) { return Math.round((parseIso(a) - parseIso(b)) / 864e5); }

  /* ---------- the current salary-to-salary cycle ---------- */
  function cycleFor(todayIso, settings, txs, accs) {
    var salaryDates = txs.filter(function (t) { return isSalary(t, accs.ofTx[t.id], settings); })
      .map(function (t) { return t.date; });
    function effectiveStart(y, m0) {
      var p = payday(y, m0, settings.salary.day);
      var early = salaryDates.filter(function (d) { return d >= addDays(p, -5) && d <= p; }).sort()[0];
      return early || p;
    }
    var t = parseIso(todayIso);
    function startOf(k) { var d = new Date(t.getFullYear(), t.getMonth() + k, 1); return effectiveStart(d.getFullYear(), d.getMonth()); }
    var k = startOf(0) <= todayIso ? 0 : -1;
    var start = startOf(k), next = startOf(k + 1);
    return { start: start, end: addDays(next, -1), next: next };
  }

  /* ---------- balances: latest message balance, plus later moves without one ---------- */
  function balances(txs, accs) {
    var out = {};
    accs.list.forEach(function (a) { out[a.id] = { value: null, asOf: null }; });
    var sorted = txs.slice().sort(function (a, b) { return (a.date + a.time + a.received) < (b.date + b.time + b.received) ? -1 : 1; });
    sorted.forEach(function (t) {
      var a = accs.ofTx[t.id]; if (!a) return;
      var b = out[a.id];
      if (t.balance != null && !isNaN(t.balance)) b.value = t.balance;
      else if (b.value != null) b.value = r3(b.value + (t.dir === 'in' ? t.amount : -t.amount));
      b.asOf = t.date;
    });
    accs.list.forEach(function (a) {
      if (a.manualBalance != null && (!out[a.id].asOf || a.manualAsOf >= out[a.id].asOf)) {
        out[a.id] = { value: a.manualBalance, asOf: a.manualAsOf };
      }
    });
    return out;
  }

  /* ---------- everything the home screen needs ---------- */
  function summary(todayIso, rawSettings, txs) {
    var settings = withDefaults(rawSettings);
    var accs = resolveAccounts(settings, txs);
    var cycle = cycleFor(todayIso, settings, txs, accs);
    var inCycle = txs.filter(function (t) { return t.date >= cycle.start && t.date <= cycle.end; });

    var spent = 0, byCat = {};
    BUDGET_CATS.forEach(function (c) { byCat[c] = 0; });
    var salary = null;
    var cardPaying = cardPaymentBills(txs);
    inCycle.forEach(function (t) {
      var a = accs.ofTx[t.id];
      var c = a ? a.category : 'Personal';
      if (countsAsSpending(t, a) && !(cardPaying[t.id] && t.spending !== true)) {
        spent += t.amount;
        byCat[c] = (byCat[c] || 0) + t.amount;
      }
      if (t.kind === 'refund' && t.spending !== false && !(a && (a.category === 'Savings' || a.category === 'Ignore'))) {
        spent -= t.amount;
        byCat[c] = (byCat[c] || 0) - t.amount;
      }
      if (isSalary(t, a, settings)) salary = (salary || 0) + t.amount;
    });

    // Checklist: ticked by hand, or automatically by a transfer of the same amount.
    var ticks = settings.ticks[cycle.start] || {};
    var used = {};
    var checklist = settings.checklist.map(function (item) {
      var manual = ticks[item.id];
      var match = inCycle.find(function (t) {
        return !used[t.id] && t.dir === 'out' && /transfer/.test(t.kind) && Math.abs(t.amount - item.amount) < 0.0005;
      });
      if (match && manual !== false) used[match.id] = true;
      var done = manual === true || (manual !== false && !!match);
      return { id: item.id, name: item.name, amount: item.amount, done: done, auto: !!match && manual == null };
    });
    var billsPaid = checklist.reduce(function (s, c) { return s + (c.done ? c.amount : 0); }, 0);

    var bal = balances(txs, accs);
    var savingsTotal = 0, hasSavings = false;
    accs.list.forEach(function (a) {
      if (a.category === 'Savings' && bal[a.id].value != null) { savingsTotal += bal[a.id].value; hasSavings = true; }
    });

    var salaryUsed = salary != null ? salary : settings.salary.amount;
    return {
      settings: settings,
      cycle: cycle,
      accounts: accs,
      balances: bal,
      spent: r3(spent),
      byCategory: byCat,
      budgets: settings.budgets,
      salaryReceived: salary,
      salary: salaryUsed,
      leftFromSalary: r3(salaryUsed - spent - billsPaid),
      billsPaid: r3(billsPaid),
      savingsAccounts: hasSavings ? r3(savingsTotal) : null,
      checklist: checklist,
      cycleTransactions: inCycle,
      cardPaying: cardPaying
    };
  }

  var api = {
    CATEGORIES: CATEGORIES, BUDGET_CATS: BUDGET_CATS, payday: payday, summary: summary,
    withDefaults: withDefaults, resolveAccounts: resolveAccounts, countsAsSpending: countsAsSpending,
    isSalary: isSalary, txKey: txKey, cardPaymentBills: cardPaymentBills, iso: iso, parseIso: parseIso, addDays: addDays
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpendlyLogic = api;
})(this);
