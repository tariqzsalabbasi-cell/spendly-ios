const assert = require('assert');
const L = require('../logic.js');
// Paydays: Dec 27 2026 is a Sunday -> 27; Mar 27 2026 is a Friday -> 26; Jun 27 2026 Saturday -> 25
assert.strictEqual(L.payday(2026, 11, 27), '2026-12-27');
assert.strictEqual(L.payday(2026, 2, 27), '2026-03-26');
assert.strictEqual(L.payday(2026, 5, 27), '2026-06-25');
const tx = (o) => Object.assign({ received: '', time: '10:00', balance: null, spending: null, ref: '' }, o);
const txs = [
  tx({ id: 's', date: '2026-11-26', bank: 'BBK', account: '99', kind: 'transfer_in', dir: 'in', amount: 1000.000 }),
  tx({ id: 'p1', date: '2026-12-17', bank: 'BBK', account: 'card 6579', kind: 'purchase', dir: 'out', amount: 2.8, balance: 425.063 }),
  tx({ id: 'p2', date: '2026-12-15', bank: 'NBK', account: 'card 6442', ref: 'credit card', kind: 'purchase', dir: 'out', amount: 155, balance: 1752.248 }),
  tx({ id: 't1', date: '2026-12-01', bank: 'BBK', account: '99', kind: 'transfer_out', dir: 'out', amount: 100 }),
  tx({ id: 'old', date: '2026-11-20', bank: 'BBK', account: 'card 6579', kind: 'purchase', dir: 'out', amount: 50 }),
];
// Nov 27 2026 is Friday -> payday Thursday 26.
const s = L.summary('2026-12-18', { accounts: [{ id: 'NBK card 6442', name: 'NBK Credit Card', type: 'credit', category: 'Son', keys: ['NBK|card 6442'] }], budgets: { Son: 200 } }, txs);
assert.strictEqual(s.cycle.start, '2026-11-26');
assert.strictEqual(s.cycle.end, '2026-12-26');
assert.strictEqual(s.spent, 157.8);
assert.strictEqual(s.byCategory.Son, 155);
assert.strictEqual(s.byCategory.Personal, 2.8);
assert.strictEqual(s.salaryReceived, 1000.000);
assert.deepStrictEqual(s.checklist.map(c => c.done), [true, false]);
assert.strictEqual(s.leftFromSalary, 1635.227);
assert.strictEqual(s.balances['BBK'].value, 425.063);
assert.strictEqual(s.accounts.list.length, 2);
console.log('logic tests passed');
