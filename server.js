'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PI_API_KEY = process.env.PI_API_KEY || '';
const PI_SANDBOX = String(process.env.PI_SANDBOX ?? 'true').toLowerCase() !== 'false';
const PI_VALIDATION_KEY = process.env.PI_VALIDATION_KEY || 'REPLACE_WITH_PI_VALIDATION_KEY_FROM_DEVCONSOLE';
const ALLOW_PREVIEW_API = String(process.env.ALLOW_PREVIEW_API || 'false').toLowerCase() === 'true';
const PI_API_BASE = process.env.PI_API_BASE || 'https://api.minepi.com';
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

function loadDb() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return { bills: [], payments: [] }; }
}
function saveDb(db) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
let db = loadDb();
if (!Array.isArray(db.bills)) db.bills = [];
if (!Array.isArray(db.payments)) db.payments = [];

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = type.startsWith('application/json') ? JSON.stringify(body) : String(body);
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 1_000_000) reject(new Error('Body too large')); else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
const cleanUsername = u => String(u || '').trim().replace(/^@/, '').slice(0, 64);
const roundPi = n => Math.round(Number(n) * 1e7) / 1e7;

async function piApi(method, pathname, body) {
  if (!PI_API_KEY) {
    const e = new Error('PI_API_KEY is not configured on the server');
    e.status = 503; throw e;
  }
  const r = await fetch(PI_API_BASE + pathname, {
    method,
    headers: { Authorization: `Key ${PI_API_KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!r.ok) {
    const e = new Error(`Pi Platform API ${method} ${pathname} failed (${r.status})`);
    e.status = 502; e.detail = data; throw e;
  }
  return data;
}

async function authenticate(req, body) {
  // Preview API is an explicit local-testing switch, never enable in production.
  if (ALLOW_PREVIEW_API && req.headers['x-preview-user']) {
    return { uid: 'preview:' + cleanUsername(req.headers['x-preview-user']), username: cleanUsername(req.headers['x-preview-user']), preview: true };
  }
  const token = (body && body.accessToken) || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) { const e = new Error('Pi access token required. Open PiSplit in Pi Browser and sign in with Pi.'); e.status = 401; throw e; }
  const r = await fetch(PI_API_BASE + '/v2/me', { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) { const e = new Error('Pi access token verification failed'); e.status = 401; throw e; }
  const me = await r.json();
  return { uid: me.uid, username: me.username };
}

function validateBillInput(body, creator) {
  const title = String(body.title || '').trim().slice(0, 120);
  const category = ['Food', 'Trip', 'Rent', 'Utilities', 'Other'].includes(body.category) ? body.category : 'Other';
  const total = roundPi(body.total);
  const mode = body.mode === 'custom' ? 'custom' : 'equal';
  if (!title) throw Object.assign(new Error('Title is required'), { status: 400 });
  if (!(total > 0) || total > 1e9) throw Object.assign(new Error('Total must be a positive Pi amount'), { status: 400 });
  let parts = Array.isArray(body.participants) ? body.participants : [];
  parts = parts.map(p => typeof p === 'string'
    ? { username: cleanUsername(p) }
    : { username: cleanUsername(p.username), amount: roundPi(p.amount) })
    .filter(p => p.username);
  // Deduplicate, creator may or may not be a participant.
  const seen = new Set(); parts = parts.filter(p => !seen.has(p.username.toLowerCase()) && seen.add(p.username.toLowerCase()));
  if (!parts.length || parts.length > 50) throw Object.assign(new Error('Add 1-50 participants'), { status: 400 });
  if (mode === 'equal') {
    const share = roundPi(total / parts.length);
    parts.forEach((p, i) => { p.amount = i === parts.length - 1 ? roundPi(total - share * (parts.length - 1)) : share; });
  } else {
    if (parts.some(p => !(p.amount > 0))) throw Object.assign(new Error('Every custom amount must be positive'), { status: 400 });
    const sum = roundPi(parts.reduce((a, p) => a + p.amount, 0));
    if (Math.abs(sum - total) > 0.0000001) throw Object.assign(new Error(`Custom amounts sum to ${sum} Pi, not ${total} Pi`), { status: 400 });
  }
  return {
    id: crypto.randomBytes(6).toString('base64url'),
    title, category, total, mode,
    creator: { uid: creator.uid, username: creator.username },
    participants: parts.map(p => ({ username: p.username, amount: p.amount, status: 'Unpaid', paymentId: null, txid: null, paidAt: null })),
    createdAt: new Date().toISOString(),
  };
}

function markPaid(paymentId, txid, metadata) {
  const bill = db.bills.find(b => b.id === (metadata && metadata.billId));
  if (!bill) return null;
  const part = bill.participants.find(p => p.username.toLowerCase() === cleanUsername(metadata.username).toLowerCase());
  if (!part) return null;
  part.status = 'Paid'; part.paymentId = paymentId; part.txid = txid || null; part.paidAt = new Date().toISOString();
  saveDb(db);
  return bill;
}

const privacy = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PiSplit Privacy Policy</title><link rel="stylesheet" href="/styles.css"></head><body><main class="legal"><h1>PiSplit Privacy Policy</h1><p>Last updated: 15 December 2026.</p><h2>What we collect</h2><p>Your Pi username and Pi user ID (provided by Pi Sign-in), split-bill titles, categories, Pi amounts, participant Pi usernames, payment IDs and transaction IDs needed to show who has paid.</p><h2>What we do not collect</h2><p>No email address, password, wallet passphrase, private key, card data, or fiat payment data. PiSplit never custodies funds: Pi payments go through the Pi SDK and Pi Platform.</p><h2>Use and sharing</h2><p>Data is used only to operate split bills and payment status. We do not sell personal data. A bill page is visible to anyone who has its shareable link, so only share links with your group.</p><h2>Retention and deletion</h2><p>Bill records are kept while the service operates so groups can verify settlement. Contact the app operator through the Pi Developer Console listing to request deletion of your bills.</p><p><a href="/">Back to PiSplit</a></p></main></body></html>`;
const terms = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PiSplit Terms of Service</title><link rel="stylesheet" href="/styles.css"></head><body><main class="legal"><h1>PiSplit Terms of Service</h1><p>Last updated: 15 December 2026.</p><p>PiSplit records shared expenses and lets participants settle their share in Pi through the Pi SDK. PiSplit is a record-keeping tool, not a bank, escrow, savings circle (arisan), or custodian of funds.</p><p>You are responsible for entering correct usernames and amounts and for reviewing every Pi payment before approving it in Pi Browser. Payments confirmed on the Pi network cannot be reversed by PiSplit.</p><p>Do not use PiSplit for unlawful activity, fraud, or to collect payments you are not owed. The service is provided as-is without warranty.</p><p><a href="/">Back to PiSplit</a></p></main></body></html>`;

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/health') return send(res, 200, { ok: true, app: 'PiSplit', sandbox: PI_SANDBOX, piApiKeyConfigured: Boolean(PI_API_KEY), bills: db.bills.length, time: new Date().toISOString() });
    if (p === '/validation.txt') return send(res, 200, PI_VALIDATION_KEY, 'text/plain; charset=utf-8');
    if (p === '/privacy') return send(res, 200, privacy, 'text/html; charset=utf-8');
    if (p === '/terms') return send(res, 200, terms, 'text/html; charset=utf-8');
    if (p === '/api/config') return send(res, 200, { sandbox: PI_SANDBOX, sdkVersion: '2.0' });

    if (p === '/api/auth/verify' && req.method === 'POST') {
      const body = await readBody(req);
      const user = await authenticate(req, body);
      return send(res, 200, { ok: true, user });
    }

    if (p === '/api/bills' && req.method === 'GET') {
      const user = await authenticate(req, {});
      const mine = db.bills.filter(b =>
        b.creator.username.toLowerCase() === user.username.toLowerCase() ||
        b.participants.some(x => x.username.toLowerCase() === user.username.toLowerCase()));
      return send(res, 200, { bills: mine });
    }
    if (p === '/api/bills' && req.method === 'POST') {
      const body = await readBody(req);
      const user = await authenticate(req, body);
      const bill = validateBillInput(body, user);
      db.bills.unshift(bill); saveDb(db);
      return send(res, 201, { bill });
    }
    const billMatch = p.match(/^\/api\/bills\/([A-Za-z0-9_-]+)$/);
    if (billMatch && req.method === 'GET') {
      const bill = db.bills.find(b => b.id === billMatch[1]);
      if (!bill) return send(res, 404, { error: 'Bill not found' });
      return send(res, 200, { bill });
    }

    if (p === '/api/payments/approve' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.paymentId) return send(res, 400, { error: 'paymentId required' });
      const payment = await piApi('POST', `/v2/payments/${encodeURIComponent(body.paymentId)}/approve`);
      db.payments.push({ paymentId: body.paymentId, stage: 'approved', at: new Date().toISOString() }); saveDb(db);
      return send(res, 200, { ok: true, payment });
    }
    if (p === '/api/payments/complete' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.paymentId || !body.txid) return send(res, 400, { error: 'paymentId and txid required' });
      const payment = await piApi('POST', `/v2/payments/${encodeURIComponent(body.paymentId)}/complete`, { txid: body.txid });
      // Verify status server-side before marking the share Paid.
      const verified = await piApi('GET', `/v2/payments/${encodeURIComponent(body.paymentId)}`);
      const status = verified && verified.status;
      const done = status && (status.developer_completed || status.transaction_verified);
      const bill = done ? markPaid(body.paymentId, body.txid, (verified && verified.metadata) || body.metadata || {}) : null;
      db.payments.push({ paymentId: body.paymentId, txid: body.txid, stage: done ? 'completed' : 'complete-unverified', at: new Date().toISOString() }); saveDb(db);
      return send(res, 200, { ok: true, verified: Boolean(done), bill, payment: verified || payment });
    }
    if (p === '/api/payments/incomplete' && req.method === 'POST') {
      const body = await readBody(req);
      const payment = body.payment || {};
      if (!payment.identifier) return send(res, 400, { error: 'payment.identifier required' });
      const txid = payment.transaction && payment.transaction.txid;
      if (txid) {
        const completed = await piApi('POST', `/v2/payments/${encodeURIComponent(payment.identifier)}/complete`, { txid });
        const bill = markPaid(payment.identifier, txid, payment.metadata || {});
        return send(res, 200, { ok: true, action: 'completed', bill, payment: completed });
      }
      // No transaction exists yet: cancel the hanging payment so the user can retry cleanly.
      const cancelled = await piApi('POST', `/v2/payments/${encodeURIComponent(payment.identifier)}/cancel`);
      return send(res, 200, { ok: true, action: 'cancelled', payment: cancelled });
    }

    if (p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });

    // Static files + SPA fallback for /bill/:id
    let file = p === '/' ? 'index.html' : p.replace(/^\//, '');
    if (p.startsWith('/bill/')) file = 'index.html';
    const full = path.join(PUBLIC_DIR, file);
    if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    }
    return send(res, 200, fs.readFileSync(full, 'utf8'), MIME[path.extname(full)] || 'text/plain; charset=utf-8');
  } catch (e) {
    return send(res, e.status || 500, { error: e.message || 'Server error', detail: e.detail || undefined });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`PiSplit listening on http://localhost:${PORT} sandbox=${PI_SANDBOX}`));
}
module.exports = { server, validateBillInput };
