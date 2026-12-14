// Teste do calendário NYSE do market-premium.js.  Uso: node tests/test_nyse.js
const fs = require('fs');
global.window = global;
global.document = { createElement: () => ({ set textContent(v) {} }), head: { appendChild() {} }, addEventListener() {} };
global.I18N = { t: k => k };
try { new Function(fs.readFileSync(__dirname + '/../js/market/market-premium.js', 'utf8'))(); } catch (e) { /* o módulo toca no DOM depois; só precisamos da função exposta */ }
const f = global.cmpNyOpenAt; if (!f) { console.log('FAIL: cmpNyOpenAt não exposta'); process.exit(1); }
// horários em UTC; NY é UTC-5 (EST) em dez/jan/mar-início e UTC-4 (EDT) de mar a nov
const cases = [
  ['2026-12-04T15:00:00Z', true,  'sex normal 10:00 EST'],
  ['2026-12-05T15:00:00Z', false, 'sábado'],
  ['2026-12-25T15:00:00Z', false, 'Natal (feriado)'],
  ['2026-11-26T15:00:00Z', false, 'Thanksgiving'],
  ['2026-11-27T17:30:00Z', true,  'dia após Thanksgiving 12:30 EST (antes do fechamento 13:00)'],
  ['2026-11-27T18:30:00Z', false, 'dia após Thanksgiving 13:30 EST (já fechou)'],
  ['2026-12-24T18:30:00Z', false, 'véspera de Natal 13:30 EST'],
  ['2026-12-24T17:30:00Z', true,  'véspera de Natal 12:30 EST'],
  ['2026-07-03T15:00:00Z', false, '4 de julho observado (sex 3/jul)'],
  ['2026-06-19T15:00:00Z', false, 'Juneteenth 2026'],
  ['2027-03-26T15:00:00Z', false, 'Good Friday 2027'],
  ['2027-12-24T15:00:00Z', false, 'Natal observado 2027'],
  ['2026-12-04T14:29:00Z', false, 'antes da abertura 9:29 EST'],
  ['2026-12-04T14:30:00Z', true,  'abertura 9:30 EST'],
  ['2026-12-04T20:59:00Z', true,  '15:59 EST'],
  ['2026-12-04T21:00:00Z', false, 'fechamento 16:00 EST'],
];
let fail = 0;
for (const [iso, want, name] of cases) { const got = f(new Date(iso)); if (got !== want) { fail++; console.log('FAIL', name, iso, 'esperado', want, 'veio', got); } else console.log('PASS', name); }
process.exit(fail ? 1 : 0);
