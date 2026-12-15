// PiSplit Cloudflare Worker port of server.js (zero deps). DB in KV binding DB, key "db".
const ASSETS = { "/": [__INDEX__, "text/html; charset=utf-8"], "/index.html": [__INDEX__, "text/html; charset=utf-8"], "/app.js": [__APPJS__, "text/javascript; charset=utf-8"], "/styles.css": [__CSS__, "text/css; charset=utf-8"] };
const PRIVACY = __PRIVACY__;
const TERMS = __TERMS__;
function send(status, body, type = "application/json; charset=utf-8") {
  const data = type.startsWith("application/json") ? JSON.stringify(body) : String(body);
  return new Response(data, { status, headers: { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin" } });
}
const cleanUsername = u => String(u || "").trim().replace(/^@/, "").slice(0, 64);
const roundPi = n => Math.round(Number(n) * 1e7) / 1e7;
async function loadDb(env) { try { const d = JSON.parse(await env.DB.get("db") || "{}"); if (!Array.isArray(d.bills)) d.bills = []; if (!Array.isArray(d.payments)) d.payments = []; return d; } catch { return { bills: [], payments: [] }; } }
async function saveDb(env, db) { await env.DB.put("db", JSON.stringify(db)); }
function err(msg, status) { const e = new Error(msg); e.status = status; return e; }
async function piApi(env, method, pathname, body) {
  if (!env.PI_API_KEY) throw err("PI_API_KEY is not configured on the server", 503);
  const r = await fetch((env.PI_API_BASE || "https://api.minepi.com") + pathname, { method, headers: { Authorization: `Key ${env.PI_API_KEY}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!r.ok) { const e = err(`Pi Platform API ${method} ${pathname} failed (${r.status})`, 502); e.detail = data; throw e; }
  return data;
}
async function authenticate(env, req, body) {
  if (String(env.ALLOW_PREVIEW_API || "false").toLowerCase() === "true" && req.headers.get("x-preview-user")) {
    const u = cleanUsername(req.headers.get("x-preview-user")); return { uid: "preview:" + u, username: u, preview: true };
  }
  const token = (body && body.accessToken) || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) throw err("Pi access token required. Open PiSplit in Pi Browser and sign in with Pi.", 401);
  const r = await fetch((env.PI_API_BASE || "https://api.minepi.com") + "/v2/me", { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw err("Pi access token verification failed", 401);
  const me = await r.json(); return { uid: me.uid, username: me.username };
}
function validateBillInput(body, creator) {
  const title = String(body.title || "").trim().slice(0, 120);
  const category = ["Food", "Trip", "Rent", "Utilities", "Other"].includes(body.category) ? body.category : "Other";
  const total = roundPi(body.total); const mode = body.mode === "custom" ? "custom" : "equal";
  if (!title) throw err("Title is required", 400);
  if (!(total > 0) || total > 1e9) throw err("Total must be a positive Pi amount", 400);
  let parts = (Array.isArray(body.participants) ? body.participants : []).map(p => typeof p === "string" ? { username: cleanUsername(p) } : { username: cleanUsername(p.username), amount: roundPi(p.amount) }).filter(p => p.username);
  const seen = new Set(); parts = parts.filter(p => !seen.has(p.username.toLowerCase()) && seen.add(p.username.toLowerCase()));
  if (!parts.length || parts.length > 50) throw err("Add 1-50 participants", 400);
  if (mode === "equal") { const share = roundPi(total / parts.length); parts.forEach((p, i) => { p.amount = i === parts.length - 1 ? roundPi(total - share * (parts.length - 1)) : share; }); }
  else { if (parts.some(p => !(p.amount > 0))) throw err("Every custom amount must be positive", 400); const sum = roundPi(parts.reduce((a, p) => a + p.amount, 0)); if (Math.abs(sum - total) > 0.0000001) throw err(`Custom amounts sum to ${sum} Pi, not ${total} Pi`, 400); }
  const bytes = new Uint8Array(6); crypto.getRandomValues(bytes);
  const id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { id, title, category, total, mode, creator: { uid: creator.uid, username: creator.username }, participants: parts.map(p => ({ username: p.username, amount: p.amount, status: "Unpaid", paymentId: null, txid: null, paidAt: null })), createdAt: new Date().toISOString() };
}
async function markPaid(env, db, paymentId, txid, metadata) {
  const bill = db.bills.find(b => b.id === (metadata && metadata.billId)); if (!bill) return null;
  const part = bill.participants.find(p => p.username.toLowerCase() === cleanUsername(metadata.username).toLowerCase()); if (!part) return null;
  part.status = "Paid"; part.paymentId = paymentId; part.txid = txid || null; part.paidAt = new Date().toISOString();
  await saveDb(env, db); return bill;
}
export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url); const p = url.pathname;
      const sandbox = String(env.PI_SANDBOX ?? "true").toLowerCase() !== "false";
      const db = await loadDb(env);
      const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      if (p === "/health") return send(200, { ok: true, app: "PiSplit", sandbox, piApiKeyConfigured: Boolean(env.PI_API_KEY), bills: db.bills.length, time: new Date().toISOString() });
      if (p === "/validation.txt") return send(200, env.PI_VALIDATION_KEY || "REPLACE_WITH_PI_VALIDATION_KEY_FROM_DEVCONSOLE", "text/plain; charset=utf-8");
      if (p === "/privacy") return send(200, PRIVACY, "text/html; charset=utf-8");
      if (p === "/terms") return send(200, TERMS, "text/html; charset=utf-8");
      if (p === "/api/config") return send(200, { sandbox, sdkVersion: "2.0" });
      if (p === "/api/auth/verify" && req.method === "POST") return send(200, { ok: true, user: await authenticate(env, req, body) });
      if (p === "/api/bills" && req.method === "GET") {
        const user = await authenticate(env, req, {});
        return send(200, { bills: db.bills.filter(b => b.creator.username.toLowerCase() === user.username.toLowerCase() || b.participants.some(x => x.username.toLowerCase() === user.username.toLowerCase())) });
      }
      if (p === "/api/bills" && req.method === "POST") {
        const user = await authenticate(env, req, body); const bill = validateBillInput(body, user);
        db.bills.unshift(bill); await saveDb(env, db); return send(201, { bill });
      }
      const m = p.match(/^\/api\/bills\/([A-Za-z0-9_-]+)$/);
      if (m && req.method === "GET") { const bill = db.bills.find(b => b.id === m[1]); return bill ? send(200, { bill }) : send(404, { error: "Bill not found" }); }
      if (p === "/api/payments/approve" && req.method === "POST") {
        if (!body.paymentId) return send(400, { error: "paymentId required" });
        const payment = await piApi(env, "POST", `/v2/payments/${encodeURIComponent(body.paymentId)}/approve`);
        db.payments.push({ paymentId: body.paymentId, stage: "approved", at: new Date().toISOString() }); await saveDb(env, db);
        return send(200, { ok: true, payment });
      }
      if (p === "/api/payments/complete" && req.method === "POST") {
        if (!body.paymentId || !body.txid) return send(400, { error: "paymentId and txid required" });
        const payment = await piApi(env, "POST", `/v2/payments/${encodeURIComponent(body.paymentId)}/complete`, { txid: body.txid });
        const verified = await piApi(env, "GET", `/v2/payments/${encodeURIComponent(body.paymentId)}`);
        const status = verified && verified.status; const done = status && (status.developer_completed || status.transaction_verified);
        const bill = done ? await markPaid(env, db, body.paymentId, body.txid, (verified && verified.metadata) || body.metadata || {}) : null;
        db.payments.push({ paymentId: body.paymentId, txid: body.txid, stage: done ? "completed" : "complete-unverified", at: new Date().toISOString() }); await saveDb(env, db);
        return send(200, { ok: true, verified: Boolean(done), bill, payment: verified || payment });
      }
      if (p === "/api/payments/incomplete" && req.method === "POST") {
        const payment = body.payment || {};
        if (!payment.identifier) return send(400, { error: "payment.identifier required" });
        const txid = payment.transaction && payment.transaction.txid;
        if (txid) { const completed = await piApi(env, "POST", `/v2/payments/${encodeURIComponent(payment.identifier)}/complete`, { txid }); const bill = await markPaid(env, db, payment.identifier, txid, payment.metadata || {}); return send(200, { ok: true, action: "completed", bill, payment: completed }); }
        const cancelled = await piApi(env, "POST", `/v2/payments/${encodeURIComponent(payment.identifier)}/cancel`);
        return send(200, { ok: true, action: "cancelled", payment: cancelled });
      }
      if (p.startsWith("/api/")) return send(404, { error: "Not found" });
      const asset = ASSETS[p] || (p.startsWith("/bill/") ? ASSETS["/"] : null);
      if (asset) return send(200, asset[0], asset[1]);
      return send(404, "Not found", "text/plain; charset=utf-8");
    } catch (e) { return send(e.status || 500, { error: e.message || "Server error", detail: e.detail || undefined }); }
  }
};
