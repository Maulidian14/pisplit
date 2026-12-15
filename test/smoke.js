'use strict';
// Boots the server on a scratch port with a temp DB and preview API enabled,
// then exercises every public endpoint. Payment approve/complete are checked
// for the honest 503 (no PI_API_KEY in tests), never faked as success.
process.env.PORT = '3199';
process.env.ALLOW_PREVIEW_API = 'true';
process.env.PI_VALIDATION_KEY = 'test-validation-key-123';
process.env.DB_FILE = require('path').join(__dirname, 'tmp-db.json');
try { require('fs').unlinkSync(process.env.DB_FILE); } catch {}
const { server } = require('../server');
const base = 'http://127.0.0.1:3199';
let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`);
  if (!cond) failures++;
}
(async () => {
  await new Promise(r => server.listen(3199, r));
  try {
    let r = await fetch(base + '/health'); let j = await r.json();
    check('GET /health', r.status === 200 && j.ok && j.sandbox === true, JSON.stringify(j));

    r = await fetch(base + '/validation.txt'); const v = await r.text();
    check('GET /validation.txt', r.status === 200 && v === 'test-validation-key-123', v);

    for (const p of ['/privacy', '/terms', '/']) {
      r = await fetch(base + p); const t = await r.text();
      check(`GET ${p}`, r.status === 200 && t.length > 200, `${t.length} bytes`);
    }

    r = await fetch(base + '/api/bills', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-preview-user': 'creator1' },
      body: JSON.stringify({ title: 'Dinner', category: 'Food', total: 10, mode: 'equal', participants: ['@alice', '@bob', '@creator1'] }),
    });
    j = await r.json();
    check('POST /api/bills equal split', r.status === 201 && j.bill.participants.length === 3 &&
      Math.abs(j.bill.participants.reduce((a, p) => a + p.amount, 0) - 10) < 1e-9, JSON.stringify(j.bill.participants));
    const billId = j.bill.id;

    r = await fetch(base + '/api/bills', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-preview-user': 'creator1' },
      body: JSON.stringify({ title: 'Bad custom', total: 10, mode: 'custom', participants: [{ username: 'alice', amount: 3 }] }),
    });
    check('POST /api/bills custom sum mismatch rejected', r.status === 400, `status ${r.status}`);

    r = await fetch(`${base}/api/bills/${billId}`); j = await r.json();
    check('GET /api/bills/:id shareable', r.status === 200 && j.bill.id === billId);

    r = await fetch(`${base}/bill/${billId}`); const html = await r.text();
    check('GET /bill/:id SPA', r.status === 200 && html.includes('PiSplit'));

    r = await fetch(base + '/api/bills', { headers: { 'x-preview-user': 'alice' } }); j = await r.json();
    check('GET /api/bills participant sees bill', r.status === 200 && j.bills.some(b => b.id === billId));

    r = await fetch(base + '/api/bills');
    check('GET /api/bills unauthenticated rejected', r.status === 401, `status ${r.status}`);

    for (const [p, body] of [
      ['/api/payments/approve', { paymentId: 'pay1' }],
      ['/api/payments/complete', { paymentId: 'pay1', txid: 'tx1' }],
      ['/api/payments/incomplete', { payment: { identifier: 'pay1' } }],
    ]) {
      r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      j = await r.json();
      check(`POST ${p} without PI_API_KEY -> 503`, r.status === 503, JSON.stringify(j));
    }
  } finally {
    server.close();
    try { require('fs').unlinkSync(process.env.DB_FILE); } catch {}
  }
  console.log(failures ? `\n${failures} FAILURES` : '\nALL TESTS PASSED');
  process.exit(failures ? 1 : 0);
})();
