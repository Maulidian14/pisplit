'use strict';
const $ = id => document.getElementById(id);
const fmt = n => `${Number(n).toLocaleString('en-US', { maximumFractionDigits: 7 })} π`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let config = { sandbox: true };
let piUser = null;       // { uid, username, accessToken }
let preview = true;
let bills = [];

const DEMO_BILLS = [
  { id: 'demo-dinner', title: 'Team dinner', category: 'Food', total: 12, mode: 'equal', creator: { username: 'demo_creator' },
    participants: [
      { username: 'alice', amount: 4, status: 'Paid', paymentId: 'demo-payment-001', txid: 'demo-txid-001' },
      { username: 'bob', amount: 4, status: 'Unpaid' },
      { username: 'you', amount: 4, status: 'Unpaid' } ] },
  { id: 'demo-trip', title: 'Weekend trip fuel', category: 'Trip', total: 9.5, mode: 'custom', creator: { username: 'demo_creator' },
    participants: [
      { username: 'carol', amount: 5, status: 'Paid', paymentId: 'demo-payment-002', txid: 'demo-txid-002' },
      { username: 'you', amount: 4.5, status: 'Paid', paymentId: 'demo-payment-003', txid: 'demo-txid-003' } ] },
];

function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  setTimeout(() => t.classList.add('hidden'), 4200);
}
async function api(path, options = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}

function myUsername() { return piUser ? piUser.username : 'you'; }
function render() {
  const me = myUsername().toLowerCase();
  let owe = 0, paid = 0, active = 0;
  for (const b of bills) {
    if (b.participants.some(p => p.status !== 'Paid')) active++;
    for (const p of b.participants) {
      if (p.status === 'Paid') paid += p.amount;
      else if (p.username.toLowerCase() === me) owe += p.amount;
    }
  }
  $('statOwe').textContent = fmt(owe);
  $('statPaid').textContent = fmt(paid);
  $('statBills').textContent = active;
  $('billList').innerHTML = bills.length ? bills.map(b => {
    const done = b.participants.filter(p => p.status === 'Paid').length;
    const pct = Math.round(done / b.participants.length * 100);
    return `<article class="bill"><h3>${esc(b.title)}</h3>
      <div class="bill-meta">${esc(b.category)} · Total ${fmt(b.total)} · by @${esc(b.creator.username)}<br>${done}/${b.participants.length} paid</div>
      <div class="progress"><i style="width:${pct}%"></i></div>
      <a class="btn" href="/bill/${encodeURIComponent(b.id)}">Open bill</a></article>`;
  }).join('') : '<p class="muted">No bills yet. Create your first split bill.</p>';
}

function renderDetail(bill) {
  const el = $('billDetail');
  const shareUrl = `${location.origin}/bill/${bill.id}`;
  el.classList.remove('hidden');
  el.innerHTML = `<h2>${esc(bill.title)}</h2>
    <p class="muted">${esc(bill.category)} · Total ${fmt(bill.total)} · Created by @${esc(bill.creator.username)}</p>
    <div class="share-row"><input id="shareUrl" readonly value="${esc(shareUrl)}"><button class="btn" id="copyBtn" type="button">Copy link</button></div>
    ${bill.participants.map(p => `<div class="participant">
      <div><strong>@${esc(p.username)}</strong> owes ${fmt(p.amount)}
      ${p.paymentId ? `<div class="muted">Payment: ${esc(p.paymentId)}${p.txid ? `<br>Txid: ${esc(p.txid)}` : ''}</div>` : ''}</div>
      <div><span class="pill ${p.status === 'Paid' ? 'pill-paid' : 'pill-unpaid'}">${esc(p.status)}</span>
      ${p.status !== 'Paid' ? `<button class="btn btn-primary payBtn" data-user="${esc(p.username)}" data-amount="${p.amount}" type="button">Pay share with Pi</button>` : ''}</div>
    </div>`).join('')}`;
  $('copyBtn').onclick = async () => { await navigator.clipboard.writeText(shareUrl).catch(() => $('shareUrl').select()); toast('Bill link copied'); };
  el.querySelectorAll('.payBtn').forEach(btn => btn.onclick = () => payShare(bill, btn.dataset.user, Number(btn.dataset.amount)));
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadBills() {
  if (preview) {
    const local = JSON.parse(localStorage.getItem('pisplit-preview-bills') || '[]');
    bills = [...local, ...DEMO_BILLS];
  } else {
    const data = await api('/api/bills', { headers: { Authorization: `Bearer ${piUser.accessToken}` } });
    bills = data.bills;
  }
  render();
  const m = location.pathname.match(/^\/bill\/(.+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    let bill = bills.find(b => b.id === id);
    if (!bill && !id.startsWith('demo-')) {
      try { bill = (await api(`/api/bills/${encodeURIComponent(id)}`)).bill; } catch { /* handled below */ }
    }
    if (bill) renderDetail(bill); else toast('Bill not found');
  }
}

async function onIncompletePaymentFound(payment) {
  try {
    await api('/api/payments/incomplete', { method: 'POST', body: JSON.stringify({ payment }) });
    toast('A previous incomplete Pi payment was cleaned up.');
  } catch (e) { console.warn('Incomplete payment cleanup failed', e); }
}

async function signInWithPi() {
  if (!window.Pi) throw new Error('Pi SDK did not load');
  Pi.init({ version: '2.0', sandbox: config.sandbox });
  const auth = await Pi.authenticate(['username', 'payments'], onIncompletePaymentFound);
  const verified = await api('/api/auth/verify', { method: 'POST', body: JSON.stringify({ accessToken: auth.accessToken }) });
  piUser = { uid: verified.user.uid, username: verified.user.username, accessToken: auth.accessToken };
  preview = false;
  $('previewBanner').classList.add('hidden');
  $('modeBadge').textContent = config.sandbox ? 'Pi Sandbox' : 'Pi Mainnet';
  $('signInBtn').textContent = `@${piUser.username}`;
  $('signInBtn').disabled = true;
  await loadBills();
}

function payShare(bill, username, amount) {
  if (preview || !piUser) { toast('Open PiSplit in Pi Browser and sign in with Pi to pay this share.'); return; }
  if (username.toLowerCase() !== piUser.username.toLowerCase()) {
    toast(`This share belongs to @${username}. Sign in as that Pi account to pay it.`); return;
  }
  Pi.createPayment(
    { amount, memo: `PiSplit: ${bill.title}`, metadata: { billId: bill.id, username }, currency: 'XPI' },
    {
      onReadyForServerApproval: async paymentId => {
        try { await api('/api/payments/approve', { method: 'POST', body: JSON.stringify({ paymentId }) }); }
        catch (e) { toast(e.message); }
      },
      onReadyForServerCompletion: async (paymentId, txid) => {
        try {
          const r = await api('/api/payments/complete', { method: 'POST', body: JSON.stringify({ paymentId, txid, metadata: { billId: bill.id, username } }) });
          toast(r.verified ? 'Paid. Thank you!' : 'Payment submitted, verification pending.');
          await loadBills();
          const fresh = bills.find(b => b.id === bill.id); if (fresh) renderDetail(fresh);
        } catch (e) { toast(e.message); }
      },
      onCancel: () => toast('Payment cancelled. Your share is still unpaid.'),
      onError: error => toast(`Pi payment error: ${error && error.message ? error.message : error}`),
    });
}

function parseParticipants(mode) {
  return $('fParticipants').value.split('\n').map(s => s.trim()).filter(Boolean).map(line => {
    const parts = line.split(/\s+/);
    return mode === 'custom'
      ? { username: parts[0].replace(/^@/, ''), amount: Number(parts[1]) }
      : { username: parts[0].replace(/^@/, '') };
  });
}

$('createForm').addEventListener('submit', async e => {
  e.preventDefault();
  const mode = document.querySelector('input[name=mode]:checked').value;
  const payload = {
    title: $('fTitle').value, category: $('fCategory').value,
    total: Number($('fTotal').value), mode, participants: parseParticipants(mode),
  };
  try {
    if (preview) {
      // Preview-only local simulation, clearly separated from real Pi bills.
      const total = payload.total;
      const parts = payload.participants.map((p, i, arr) => ({
        username: p.username,
        amount: mode === 'custom' ? p.amount : Math.round((total / arr.length) * 1e7) / 1e7,
        status: 'Unpaid',
      }));
      if (mode === 'custom' && Math.abs(parts.reduce((a, p) => a + p.amount, 0) - total) > 1e-7) throw new Error('Custom amounts must add up to the total');
      const bill = { id: 'demo-' + Date.now().toString(36), ...payload, creator: { username: 'you' }, participants: parts };
      const local = JSON.parse(localStorage.getItem('pisplit-preview-bills') || '[]');
      local.unshift(bill); localStorage.setItem('pisplit-preview-bills', JSON.stringify(local));
      bills = [bill, ...bills]; render(); renderDetail(bill);
      toast('Preview bill created locally. Open in Pi Browser for a real bill.');
    } else {
      const r = await api('/api/bills', { method: 'POST', body: JSON.stringify({ ...payload, accessToken: piUser.accessToken }) });
      bills.unshift(r.bill); render(); renderDetail(r.bill);
      toast('Bill created. Copy the share link for your group.');
    }
    e.target.reset();
    document.querySelector('input[name=mode][value=equal]').checked = true;
    $('customHint').classList.add('hidden');
  } catch (err) { toast(err.message); }
});
document.querySelectorAll('input[name=mode]').forEach(r => r.addEventListener('change', () => {
  $('customHint').classList.toggle('hidden', document.querySelector('input[name=mode]:checked').value !== 'custom');
}));
$('signInBtn').addEventListener('click', async () => {
  try { await signInWithPi(); toast(`Signed in as @${piUser.username}`); }
  catch { toast('Pi Sign-in is only available inside Pi Browser.'); enterPreview(); }
});

function enterPreview() {
  preview = true;
  $('previewBanner').classList.remove('hidden');
  $('modeBadge').textContent = 'Preview Mode';
  loadBills().catch(() => { bills = DEMO_BILLS; render(); });
}

(async function boot() {
  try { config = await api('/api/config'); } catch { /* defaults */ }
  // Pi Browser exposes the Pi SDK bridge; a plain desktop browser does not complete authenticate.
  // Try sign-in with a short timeout, otherwise fall back to a full Preview Mode UI.
  try {
    await Promise.race([
      signInWithPi(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 6000)),
    ]);
  } catch { enterPreview(); }
})();
