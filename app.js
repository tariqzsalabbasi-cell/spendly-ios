/* Spendly (iPhone) – screens and syncing with the Google Sheet. */
(function () {
  'use strict';
  var L = window.SpendlyLogic;
  var VERSION = '1.1.0';
  var LS = { conf: 'sp.conf', state: 'sp.state', outbox: 'sp.outbox', meta: 'sp.meta' };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var CAT_LABEL = { Personal: 'Personal', Son: 'My son', Travel: 'Travel', Savings: 'Savings', Ignore: "Don't track" };

  function lsGet(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }

  /* One-tap setup link: …/#setup=<url>|<token> */
  (function () {
    var m = /#setup=([^|]+)\|(.+)$/.exec(location.hash);
    if (m) {
      lsSet(LS.conf, { url: decodeURIComponent(m[1]), token: decodeURIComponent(m[2]) });
      history.replaceState(null, '', location.pathname);
    }
  })();

  var conf = lsGet(LS.conf, { url: '', token: '' });
  var server = lsGet(LS.state, { transactions: [], settings: {}, unread: 0 });
  var outbox = lsGet(LS.outbox, []);
  var meta = lsGet(LS.meta, { lastSync: null, lastError: null });
  var current = 'home';
  var actFilter = 'cycle';

  /* ---------------- helpers ---------------- */
  function $(s) { return document.querySelector(s); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function bhd(n) { return (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 }); }
  function bhdShort(n) { return (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 3 }); }
  function today() { return L.iso(new Date()); }
  function shortDate(s) { var d = L.parseIso(s); return d.getDate() + ' ' + MONTHS[d.getMonth()]; }
  function dayHeader(s) {
    if (s === today()) return 'Today';
    if (s === L.addDays(today(), -1)) return 'Yesterday';
    var d = L.parseIso(s); return DAYS[d.getDay()] + ', ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
  }
  function daysBetween(a, b) { return Math.round((L.parseIso(b) - L.parseIso(a)) / 864e5); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  var toastT;
  function toast(m) { var t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 3000); }
  function catColor(c) { return 'var(--c-' + (c || 'Personal') + ')'; }

  /* ---------------- local state + pending changes ---------------- */
  function view() {
    var st = JSON.parse(JSON.stringify(server));
    st.settings = st.settings || {};
    outbox.forEach(function (op) {
      if (op.type === 'setting') st.settings[op.key] = op.value;
      if (op.type === 'spending') st.transactions.forEach(function (t) { if (t.id === op.id) t.spending = op.value; });
    });
    return st;
  }
  function queue(op) {
    op.opId = uid();
    outbox = outbox.filter(function (o) {
      if (o.inFlight) return true;
      if (op.type === 'setting' && o.type === 'setting' && o.key === op.key) return false;
      if (op.type === 'spending' && o.type === 'spending' && o.id === op.id) return false;
      return true;
    });
    outbox.push(op); lsSet(LS.outbox, outbox);
    render(); scheduleSync(600);
  }
  function saveSetting(key, value) { queue({ type: 'setting', key: key, value: value }); }

  /* ---------------- network ---------------- */
  var syncing = false, syncTimer = null, retry = 4000;
  function api(body) {
    if (!conf.url || !conf.token) return Promise.reject(new Error('NOT_CONFIGURED'));
    body.token = conf.token;
    return fetch(conf.url, {
      method: 'POST', redirect: 'follow', cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body)
    }).then(function (r) { return r.text(); }, function () { throw new Error('No connection'); })
      .then(function (txt) {
        var d; try { d = JSON.parse(txt); } catch (e) { var er = new Error('The link did not return data – check it in Settings.'); er.fatal = true; throw er; }
        if (!d.ok) { var e2 = new Error(d.error || 'Server error'); e2.fatal = true; e2.code = d.code; throw e2; }
        return d;
      });
  }
  function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(function () { sync(); }, ms || 0); }
  function sync() {
    if (syncing) return Promise.resolve();
    if (!conf.url || !conf.token) { setStatus('error', 'Set up'); return Promise.resolve(); }
    syncing = true; setStatus('busy', 'Syncing');
    var batch = outbox.slice(); batch.forEach(function (o) { o.inFlight = true; });
    var req = batch.length ? { action: 'batch', ops: batch.map(function (o) { var c = Object.assign({}, o); delete c.inFlight; return c; }) } : { action: 'load' };
    return api(req).then(function (d) {
      var sent = {}; batch.forEach(function (o) { sent[o.opId] = true; });
      outbox = outbox.filter(function (o) { return !sent[o.opId]; }); lsSet(LS.outbox, outbox);
      server = { transactions: d.transactions || [], settings: d.settings || {}, unread: d.unread || 0 };
      lsSet(LS.state, server);
      meta = { lastSync: new Date().toISOString(), lastError: null }; lsSet(LS.meta, meta);
      var bad = (d.results || []).filter(function (r) { return !r.ok; });
      if (bad.length) toast('A change was not saved: ' + bad[0].error);
      syncing = false; retry = 4000; setStatus('ok', 'Synced'); render();
      if (outbox.length) scheduleSync(300);
    }, function (err) {
      outbox.forEach(function (o) { delete o.inFlight; });
      syncing = false; meta.lastError = err.message; lsSet(LS.meta, meta);
      if (err.fatal || err.message === 'NOT_CONFIGURED') { setStatus('error', 'Check settings'); if (err.code === 'AUTH') toast('Key rejected – check Settings'); }
      else { setStatus('offline', 'Offline'); scheduleSync(retry); retry = Math.min(retry * 2, 120000); }
      if (current === 'settings') render();
    });
  }
  function setStatus(cls, label) { var b = $('#sync'); b.className = 'sync ' + cls; b.querySelector('.label').textContent = label; }

  /* ---------------- rendering ---------------- */
  function render() {
    var st = view();
    var s = L.summary(today(), st.settings, st.transactions);
    var left = daysBetween(today(), s.cycle.next);
    $('#cycle-label').textContent = shortDate(s.cycle.start) + ' – ' + shortDate(s.cycle.end) + ' · salary in ' + left + (left === 1 ? ' day' : ' days');
    if (current === 'home') renderHome(s, st);
    if (current === 'activity') renderActivity(s, st);
    if (current === 'settings') renderSettings(s, st);
  }

  function renderHome(s, st) {
    var root = $('#view-home'); root.innerHTML = '';
    if (!conf.url) { root.appendChild(setupCard()); return; }

    var hero = el('div', 'card hero');
    hero.appendChild(el('div', 'label', 'Spent this month'));
    var big = el('div', 'big'); big.appendChild(el('small', null, 'BHD')); big.appendChild(document.createTextNode(bhd(s.spent))); hero.appendChild(big);
    var pair = el('div', 'pair');
    var a = el('div'); a.appendChild(el('div', 'small muted', 'Left from salary'));
    a.appendChild(el('div', 'v ' + (s.leftFromSalary < 0 ? 'bad' : 'good'), bhd(s.leftFromSalary)));
    var b = el('div'); b.appendChild(el('div', 'small muted', 'Savings accounts'));
    b.appendChild(el('div', 'v', s.savingsAccounts == null ? '—' : bhd(s.savingsAccounts)));
    pair.appendChild(a); pair.appendChild(b); hero.appendChild(pair);
    if (s.salaryReceived == null) hero.appendChild(el('div', 'small muted', 'Salary not seen yet this month – using ' + bhdShort(s.salary) + '.')).style.marginTop = '8px';
    root.appendChild(hero);

    var cats = L.BUDGET_CATS.filter(function (c) { return (s.budgets[c] || 0) > 0 || (s.byCategory[c] || 0) > 0; });
    if (cats.length) {
      var bc = el('div', 'card'); bc.appendChild(el('h2', null, 'Budgets'));
      cats.forEach(function (c) {
        var spent = s.byCategory[c] || 0, budget = +s.budgets[c] || 0;
        var w = el('div', 'budget'), top = el('div', 'budget-top');
        top.appendChild(el('b', null, CAT_LABEL[c]));
        var right = budget ? (spent > budget ? bhdShort(spent - budget) + ' over' : bhdShort(budget - spent) + ' left of ' + bhdShort(budget)) : bhdShort(spent) + ' spent';
        top.appendChild(el('span', 'muted small' + (budget && spent > budget ? ' bad' : ''), right));
        var bar = el('div', 'bar'), fill = el('i');
        fill.style.width = (budget ? Math.min(100, spent / budget * 100) : (spent ? 100 : 0)) + '%';
        fill.style.background = budget && spent > budget ? 'var(--bad)' : catColor(c);
        bar.appendChild(fill); w.appendChild(top); w.appendChild(bar); bc.appendChild(w);
      });
      root.appendChild(bc);
    }

    if (s.checklist.length) {
      var cc = el('div', 'card'); cc.appendChild(el('h2', null, 'Monthly checklist'));
      s.checklist.forEach(function (item) {
        var r = el('div', 'row tap');
        var box = el('button', 'check' + (item.done ? ' on' : '')); box.setAttribute('aria-label', 'Done');
        var g = el('div', 'grow'); g.appendChild(el('div', 'title', item.name));
        g.appendChild(el('div', 'sub', item.done ? (item.auto ? 'Transfer found' : 'Done') : 'Not yet'));
        r.appendChild(box); r.appendChild(g); r.appendChild(el('div', 'amt', bhdShort(item.amount)));
        r.onclick = function () {
          var ticks = JSON.parse(JSON.stringify(s.settings.ticks || {}));
          ticks[s.cycle.start] = ticks[s.cycle.start] || {};
          ticks[s.cycle.start][item.id] = !item.done;
          saveSetting('ticks', ticks);
        };
        cc.appendChild(r);
      });
      root.appendChild(cc);
    }

    var ac = el('div', 'card'); ac.appendChild(el('h2', null, 'Accounts'));
    if (!s.accounts.list.length) ac.appendChild(el('div', 'muted small', 'Accounts appear here after the first bank SMS arrives.'));
    s.accounts.list.forEach(function (acc) {
      if (acc.category === 'Ignore') return;
      var r = el('div', 'row');
      var d = el('span', 'dotc'); d.style.background = catColor(acc.category); r.appendChild(d);
      var g = el('div', 'grow'); g.appendChild(el('div', 'title', acc.name));
      var bal = s.balances[acc.id];
      g.appendChild(el('div', 'sub', CAT_LABEL[acc.category] + (bal.asOf ? ' · ' + shortDate(bal.asOf) : '')));
      r.appendChild(g);
      r.appendChild(el('div', 'amt', bal.value == null ? '—' : (acc.type === 'credit' ? bhd(bal.value) + ' avail.' : bhd(bal.value))));
      ac.appendChild(r);
    });
    root.appendChild(ac);
  }

  function applySetupLink(text) {
    var m = /#setup=([^|\s]+)\|(\S+)/.exec(text || '');
    if (!m) return false;
    conf = { url: decodeURIComponent(m[1]), token: decodeURIComponent(m[2]) };
    lsSet(LS.conf, conf); return true;
  }
  function setupCard() {
    var c = el('div', 'card');
    c.appendChild(el('h2', null, 'Welcome'));
    c.appendChild(el('p', null, 'Paste the setup link you were sent, then tap Connect.'));
    var i = el('input', 'in'); i.placeholder = 'Setup link'; i.setAttribute('autocapitalize', 'off'); c.appendChild(i);
    var b = el('button', 'btn block', 'Connect');
    b.onclick = function () {
      if (!applySetupLink(i.value)) { toast('That isn’t a setup link'); return; }
      sync().then(function () { if (!meta.lastError) toast('Connected'); });
    };
    c.appendChild(b);
    return c;
  }

  function txRow(t, s) {
    var acc = s.accounts.ofTx[t.id];
    var spending = L.countsAsSpending(t, acc) && !(s.cardPaying && s.cardPaying[t.id] && t.spending !== true);
    var r = el('div', 'row tap' + (t.dir === 'out' && !spending ? ' dim' : ''));
    var d = el('span', 'dotc'); d.style.background = catColor(acc && acc.category); r.appendChild(d);
    var salary = L.isSalary(t, acc, s.settings);
    var g = el('div', 'grow'); g.appendChild(el('div', 'title', salary ? 'Salary' : (t.merchant || (t.dir === 'in' ? 'Money in' : 'Payment'))));
    var sub = (acc ? acc.name : t.bank) + (t.time ? ' · ' + t.time : '');
    if (salary) sub += ' · Salary';
    else if (t.dir === 'out' && !spending) sub += ' · not spending';
    g.appendChild(el('div', 'sub', sub)); r.appendChild(g);
    r.appendChild(el('div', 'amt' + (t.dir === 'in' ? ' in' : ''), (t.dir === 'in' ? '+' : '−') + bhd(t.amount)));
    r.onclick = function () { openTx(t, s); };
    return r;
  }

  function renderActivity(s, st) {
    var root = $('#view-activity'); root.innerHTML = '';
    var seg = el('div', 'seg'); seg.style.marginBottom = '12px';
    [['cycle', 'This month'], ['all', 'Everything']].forEach(function (o) {
      var b = el('button', actFilter === o[0] ? 'on' : '', o[1]);
      b.onclick = function () { actFilter = o[0]; render(); }; seg.appendChild(b);
    });
    root.appendChild(seg);
    var list = (actFilter === 'cycle' ? s.cycleTransactions : st.transactions).slice()
      .sort(function (a, b) { return (b.date + b.time + b.received) > (a.date + a.time + a.received) ? 1 : -1; });
    if (!list.length) { root.appendChild(el('div', 'empty', 'No transactions yet.')); return; }
    var lastDay = null, card = null;
    list.forEach(function (t) {
      if (t.date !== lastDay) {
        lastDay = t.date; root.appendChild(el('div', 'day', dayHeader(t.date)));
        card = el('div', 'card list-card'); root.appendChild(card);
      }
      card.appendChild(txRow(t, s));
    });
  }

  function openTx(t, s) {
    var acc = s.accounts.ofTx[t.id];
    var c = $('#sheet-card'); c.innerHTML = '';
    c.appendChild(el('h3', null, t.merchant || 'Transaction'));
    c.appendChild(el('div', 'muted small', dayHeader(t.date) + (t.time ? ' at ' + t.time : '')));
    var box = el('div'); box.style.margin = '12px 0';
    [['Amount', (t.dir === 'in' ? '+' : '−') + 'BHD ' + bhd(t.amount)], ['Account', acc ? acc.name : t.bank],
      ['Category', acc ? CAT_LABEL[acc.category] : '—'], ['Balance after', t.balance == null ? '—' : 'BHD ' + bhd(t.balance)],
      ['Details', t.ref || '—']].forEach(function (kv) {
      var r = el('div', 'kv'); r.appendChild(el('span', 'muted', kv[0])); r.appendChild(el('span', null, kv[1])); box.appendChild(r);
    });
    c.appendChild(box);
    if (t.dir === 'out') {
      c.appendChild(el('label', 'f', 'Count as spending?'));
      var seg = el('div', 'seg');
      [[null, 'Auto'], [true, 'Yes'], [false, 'No']].forEach(function (o) {
        var b = el('button', t.spending === o[0] ? 'on' : '', o[1]);
        b.onclick = function () { closeSheet(); queue({ type: 'spending', id: t.id, value: o[0] }); };
        seg.appendChild(b);
      });
      c.appendChild(seg);
      c.appendChild(el('div', 'small muted', 'Auto: card purchases count, transfers don’t.')).style.marginTop = '8px';
    }
    var close = el('button', 'btn ghost block', 'Close'); close.onclick = closeSheet; c.appendChild(close);
    $('#sheet').hidden = false;
  }
  function closeSheet() { $('#sheet').hidden = true; }

  /* ---------------- settings ---------------- */
  function field(parent, label, value, type, onChange, attrs) {
    parent.appendChild(el('label', 'f', label));
    var i = el('input', 'in'); i.type = type || 'text'; i.value = value == null ? '' : value;
    if (attrs) Object.keys(attrs).forEach(function (k) { i.setAttribute(k, attrs[k]); });
    i.onchange = function () { onChange(i.value); };
    parent.appendChild(i); return i;
  }
  function select(parent, label, value, options, onChange) {
    if (label) parent.appendChild(el('label', 'f', label));
    var s = el('select', 'in');
    options.forEach(function (o) { var op = el('option', null, o[1]); op.value = o[0]; if (o[0] === value) op.selected = true; s.appendChild(op); });
    s.onchange = function () { onChange(s.value); }; parent.appendChild(s); return s;
  }
  function cleanAccounts(list) { return list.map(function (a) { var c = Object.assign({}, a); delete c.isNew; return c; }); }

  function renderSettings(s, st) {
    var root = $('#view-settings'); root.innerHTML = '';

    /* accounts */
    var ac = el('div', 'card'); ac.appendChild(el('h2', null, 'Accounts & categories'));
    if (!s.accounts.list.length) ac.appendChild(el('div', 'small muted', 'Accounts are added automatically when their first SMS arrives.'));
    s.accounts.list.forEach(function (acc, idx) {
      var w = el('div', 'acc-edit');
      function update(fn) { var list = cleanAccounts(s.accounts.list); fn(list[idx]); saveSetting('accounts', list); }
      field(w, 'Name', acc.name, 'text', function (v) { update(function (a) { a.name = v.trim() || a.name; }); });
      var g = el('div', 'grid2');
      var c1 = el('div'), c2 = el('div');
      select(c1, 'Category', acc.category, L.CATEGORIES.map(function (c) { return [c, CAT_LABEL[c]]; }), function (v) { update(function (a) { a.category = v; }); });
      select(c2, 'Type', acc.type, [['account', 'Bank account'], ['credit', 'Credit card']], function (v) { update(function (a) { a.type = v; }); });
      g.appendChild(c1); g.appendChild(c2); w.appendChild(g);
      var bal = s.balances[acc.id];
      field(w, 'Correct the balance (optional)', '', 'number', function (v) {
        if (v === '') return;
        update(function (a) { a.manualBalance = Math.round(parseFloat(v) * 1000) / 1000; a.manualAsOf = today(); });
        toast('Balance updated');
      }, { inputmode: 'decimal', step: '0.001', placeholder: bal.value == null ? 'Unknown' : bhd(bal.value) });
      w.appendChild(el('div', 'small muted', 'Reads: ' + acc.keys.map(function (k) { return k.replace('|', ' '); }).join(', '))).style.marginTop = '6px';
      ac.appendChild(w);
    });
    root.appendChild(ac);

    /* budgets */
    var bc = el('div', 'card'); bc.appendChild(el('h2', null, 'Monthly budgets (BHD)'));
    var bg = el('div', 'grid2');
    L.BUDGET_CATS.forEach(function (c) {
      var cell = el('div');
      field(cell, CAT_LABEL[c], s.budgets[c] || '', 'number', function (v) {
        var b = Object.assign({}, s.budgets); b[c] = v === '' ? 0 : +v; saveSetting('budgets', b);
      }, { inputmode: 'decimal', step: '0.001', placeholder: '0' });
      bg.appendChild(cell);
    });
    bc.appendChild(bg);
    bc.appendChild(el('div', 'small muted', 'Spending is put in a category by the account it comes from.')).style.marginTop = '8px';
    root.appendChild(bc);

    /* salary */
    var sc = el('div', 'card'); sc.appendChild(el('h2', null, 'Salary'));
    var sg = el('div', 'grid2'), s1 = el('div'), s2 = el('div');
    field(s1, 'Amount', s.settings.salary.amount, 'number', function (v) {
      saveSetting('salary', Object.assign({}, s.settings.salary, { amount: +v || 0 }));
    }, { inputmode: 'decimal', step: '0.001' });
    field(s2, 'Day of month', s.settings.salary.day, 'number', function (v) {
      saveSetting('salary', Object.assign({}, s.settings.salary, { day: Math.min(31, Math.max(1, +v || 27)) }));
    }, { inputmode: 'numeric', min: 1, max: 31 });
    sg.appendChild(s1); sg.appendChild(s2); sc.appendChild(sg);
    var accOpts = s.accounts.list.map(function (a) { return [a.id, a.name]; });
    if (!accOpts.some(function (o) { return o[0] === s.settings.salary.account; })) accOpts.unshift([s.settings.salary.account, s.settings.salary.account]);
    select(sc, 'Paid into', s.settings.salary.account, accOpts, function (v) {
      saveSetting('salary', Object.assign({}, s.settings.salary, { account: v }));
    });
    sc.appendChild(el('div', 'small muted', 'If the day is a Friday or Saturday, the month starts on the Thursday before.')).style.marginTop = '8px';
    root.appendChild(sc);

    /* checklist */
    var cc = el('div', 'card'); cc.appendChild(el('h2', null, 'Monthly checklist'));
    s.settings.checklist.forEach(function (item, idx) {
      var w = el('div', 'grid2'); w.style.alignItems = 'end';
      var a = el('div'), b = el('div');
      function upd(fn) { var list = JSON.parse(JSON.stringify(s.settings.checklist)); fn(list); saveSetting('checklist', list); }
      field(a, 'Name', item.name, 'text', function (v) { upd(function (l) { l[idx].name = v.trim() || l[idx].name; }); });
      field(b, 'Amount', item.amount, 'number', function (v) { upd(function (l) { l[idx].amount = +v || 0; }); }, { inputmode: 'decimal', step: '0.001' });
      w.appendChild(a); w.appendChild(b); cc.appendChild(w);
      var rm = el('button', 'btn danger', 'Remove'); rm.onclick = function () { upd(function (l) { l.splice(idx, 1); }); }; cc.appendChild(rm);
    });
    var add = el('button', 'btn ghost block', 'Add item');
    add.onclick = function () { var l = JSON.parse(JSON.stringify(s.settings.checklist)); l.push({ id: uid(), name: 'New item', amount: 0 }); saveSetting('checklist', l); };
    cc.appendChild(add);
    cc.appendChild(el('div', 'small muted', 'An item ticks itself when a transfer of the same amount arrives.')).style.marginTop = '8px';
    root.appendChild(cc);

    /* connection */
    var cn = el('div', 'card'); cn.appendChild(el('h2', null, 'Connection'));
    var u = field(cn, 'Link', conf.url, 'url', function () {}, { placeholder: 'https://script.google.com/macros/s/…/exec' });
    var k = field(cn, 'Key', conf.token, 'text', function () {}, { autocapitalize: 'off', autocomplete: 'off' });
    var save = el('button', 'btn block', 'Save & sync');
    save.onclick = function () { if (applySetupLink(u.value)) { sync(); render(); return; } conf = { url: u.value.trim(), token: k.value.trim() }; lsSet(LS.conf, conf); sync().then(function () { if (!meta.lastError) toast('Connected'); }); };
    cn.appendChild(save);
    var info = meta.lastError ? 'Last problem: ' + meta.lastError : (meta.lastSync ? 'Last synced ' + new Date(meta.lastSync).toLocaleString() : 'Not synced yet');
    cn.appendChild(el('div', 'small muted', info)).style.marginTop = '8px';
    if (st.unread) cn.appendChild(el('div', 'small', st.unread + ' bank message(s) couldn’t be read yet – they are kept in the sheet.')).style.marginTop = '6px';
    root.appendChild(cn);

    root.appendChild(el('div', 'small muted', 'Spendly ' + VERSION)).style.cssText = 'text-align:center;margin:8px 0 18px';
  }

  /* ---------------- navigation ---------------- */
  function go(name) {
    current = name;
    ['home', 'activity', 'settings'].forEach(function (v) { $('#view-' + v).hidden = v !== name; });
    document.querySelectorAll('.tabs button').forEach(function (b) { b.classList.toggle('active', b.dataset.view === name); });
    window.scrollTo(0, 0); render();
  }
  document.querySelectorAll('.tabs button').forEach(function (b) { b.onclick = function () { go(b.dataset.view); }; });
  $('#sync').onclick = function () { scheduleSync(0); };
  $('#sheet').onclick = function (e) { if (e.target.id === 'sheet') closeSheet(); };
  document.addEventListener('visibilitychange', function () { if (!document.hidden) scheduleSync(0); });
  window.addEventListener('online', function () { scheduleSync(0); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});

  setStatus(meta.lastError ? 'error' : 'ok', conf.url ? 'Synced' : 'Set up');
  render();
  scheduleSync(0);
})();
