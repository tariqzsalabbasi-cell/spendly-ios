const assert = require('assert');
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync(__dirname + '/../apps-script/Code.gs', 'utf8');
const ctx = { module: { exports: {} } }; vm.createContext(ctx); vm.runInContext(src, ctx);
const { parseSms } = ctx.module.exports;
const now = new Date(2026, 11, 18, 12, 0);
const cases = [
 ['BBK','Your account BH68BBKU00200XXXXXXX99 was credited by BHD1000.000\nfrom BH49NBOK05500XXXXXXX00 for Fawri /SNDT/CR/891901/IBAN on 27/04/2026 13:26 ref:NBO102A6042601OP.For help 17207777',
  {bank:'BBK',account:'99',kind:'transfer_in',dir:'in',amount:1000.000,balance:null,date:'2026-04-27',time:'13:26'}],
 ['BBK','Your account BH68BBKU00200XXXXXXX99 was debited by BHD100.000 to BH12ILAB00000XXXXXXX45 for Fawri /SNDT/DR/123/IBAN on 01/12/2026 09:10 ref:X.For help 17207777',
  {bank:'BBK',account:'99',kind:'transfer_out',dir:'out',amount:100,date:'2026-12-01'}],
 ['BBK','Thank you for using BBK CARD ending in 6579 for BHD 2.800 at BRANDS FOR LESS WLL MANAMA BH on DEC 17, 11:07 . A/C bal BHD 425.063. For help 17207777',
  {bank:'BBK',account:'card 6579',kind:'purchase',amount:2.8,balance:425.063,merchant:'BRANDS FOR LESS WLL MANAMA BH',date:'2026-12-17',time:'11:07'}],
 ['NBK','Thank you for using credit card 4285XXX6442 for BHD 155.000 at DR RANAS AESTHETIC on 15/12/2026 16:22. Available balance: BHD 1,752.248. For enquiry 17155555.',
  {bank:'NBK',account:'card 6442',kind:'purchase',amount:155,balance:1752.248,merchant:'DR RANAS AESTHETIC',date:'2026-12-15',time:'16:22'}],
 ['ilabank','Success! Purchase at TALABAT using card ****1234 for BHD 4.500 on 18/12/2026 13:05 debited from Main Account Balance BHD 50.250 Enquiry 17123456',
  {bank:'ILA',kind:'purchase',amount:4.5,balance:50.25,merchant:'TALABAT'}],
 ['ilabank','Success! Fawri+ transfer of BHD 20.000 to IBAN ****1111 is completed on 18/12/2026 13:05 Ref ABC Balance BHD 30.250 Enquiry 17123456',
  {bank:'ILA',kind:'transfer_out',amount:20,balance:30.25}],
 ['ilabank','Success! Fawri+ transfer of BHD 20.000 from IBAN ****1111 credited to Main Account on 18/12/2026 13:05 Ref ABC Balance BHD 50.250 Enquiry 17123456',
  {bank:'ILA',kind:'transfer_in',amount:20}],
 ['NBK','Your payment of BHD 300.000 has been received for your credit card ending 6442. Available balance BHD 2,052.248',
  {bank:'NBK',kind:'card_payment',dir:'in',amount:300,account:'card 6442'}],
 ['BBK','Your OTP code is 123456 for BHD 5.000 purchase', null],
];
let n=0;
for (const [s,t,exp] of cases) {
  const r = parseSms(t,s,now);
  if (exp===null) { assert.strictEqual(r,null,t); n++; continue; }
  assert(r, 'not parsed: '+t);
  for (const k in exp) assert.deepStrictEqual(r[k], exp[k], k+' in '+t+' got '+JSON.stringify(r));
  n++;
}
console.log(n+'/'+cases.length+' passed');
