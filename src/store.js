const crypto = require('node:crypto');
const { db, balance, move, atomic } = require('./db');
const api = require('./api');

const rp = (n) => 'Rp' + Number(n || 0).toLocaleString('id-ID');
const sell = (price) => Math.ceil((price * (1 + Number(process.env.MARGIN_PERCENT || 10) / 100)) / 100) * 100;
const newRef = (prefix) => `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

const KINDS = {
  order: { create: '/order', get: (r) => `/order/${r}`, final: ['success', 'failed', 'canceled'] },
  deposit: { create: '/deposit', get: (r) => `/deposit/${r}`, final: ['success', 'failed', 'expired'] },
  esim: { create: '/esim/order', get: (r) => `/esim/order/${r}`, final: ['ready', 'failed', 'expired'] },
  imei: { create: '/imei/order', get: (r) => `/imei/order/${r}`, final: ['done', 'failed', 'expired'] },
  sms: { create: '/sms/order', get: (r) => `/sms/order/${r}`, final: ['success', 'expired', 'canceled', 'failed'] },
  ai: { get: (r, tx) => `/ai/tasks/${JSON.parse(tx.body).task}`, final: ['completed', 'failed'] },
};

let notify = async () => {};
const onNotify = (fn) => { notify = fn; };

const getTx = (ref) => db.prepare('SELECT * FROM tx WHERE ref=?').get(ref);
function ownTx(ref, userId, kind) {
  const tx = getTx(ref);
  if (!tx || tx.user_id !== userId || (kind && tx.kind !== kind)) throw new Error('Transaksi tidak ditemukan.');
  return tx;
}
const insert = (ref, userId, kind, title, paid, body) =>
  db.prepare('INSERT INTO tx (ref,user_id,kind,title,paid,body,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(ref, userId, kind, title, paid, JSON.stringify(body), Date.now());

// Terapkan status dari API/callback. Aman dipanggil berulang kali.
function apply(ref, data, quiet = false) {
  const out = atomic(() => {
    const tx = getTx(ref);
    if (!tx || !data?.status) return null;
    const isFinal = KINDS[tx.kind].final.includes(data.status);
    if (tx.final && !isFinal) return { tx, changed: false };

    let refund = tx.refunded;
    if (tx.kind === 'deposit') {
      if (data.status === 'success' && !tx.final) move(tx.user_id, JSON.parse(tx.body).amount, `Top up ${ref}`);
    } else {
      const full = ['failed', 'canceled'].includes(data.status) || (tx.kind === 'sms' && data.status === 'expired');
      const cost = data.total ?? data.price ?? 0;
      let target = 0;
      if (full) target = tx.paid;
      else if (data.refunded > 0 && cost > 0) target = Math.min(tx.paid, Math.floor((tx.paid * data.refunded) / cost));
      if (target > tx.refunded) {
        move(tx.user_id, target - tx.refunded, `Refund ${ref}`);
        refund = target;
      }
    }
    const changed = tx.status !== data.status || refund !== tx.refunded ||
      (tx.kind === 'sms' && data.otp && JSON.parse(tx.result || '{}').otp !== data.otp);
    db.prepare('UPDATE tx SET status=?, final=?, refunded=?, result=? WHERE ref=?')
      .run(data.status, isFinal ? 1 : 0, refund, JSON.stringify(data), ref);
    return { tx: getTx(ref), changed };
  });
  if (out?.changed && !quiet) notify(out.tx, data).catch(() => {});
  return out?.tx;
}

function reject(ref, message) {
  apply(ref, { status: 'failed', message }, true);
}

// Potong saldo dulu, baru panggil API. Refund hanya bila pasti gagal.
async function purchase(userId, kind, title, paid, body, prefix) {
  const ref = newRef(prefix);
  body = { ref_id: ref, ...body };
  atomic(() => {
    if (!move(userId, -paid, `Beli ${ref}`)) {
      throw new Error(`Saldo kurang. Harga ${rp(paid)}, saldo kamu ${rp(balance(userId))}. Pakai /topup.`);
    }
    insert(ref, userId, kind, title, paid, body);
  });
  try {
    const data = await api.post(KINDS[kind].create, body);
    return { tx: apply(ref, data, true), data };
  } catch (e) {
    if ([400, 401, 402, 403, 404, 422, 429].includes(e.status)) {
      reject(ref, e.message);
      const hidden = ['insufficient_balance', 'unauthorized', 'ip_not_whitelisted', 'reseller_required'].includes(e.code);
      if (hidden) console.error('PERLU TINDAKAN ADMIN:', e.code, e.message);
      throw new Error(`${hidden ? 'Toko sedang tidak bisa memproses pesanan.' : e.message} Saldo sudah dikembalikan.`);
    }
    return { tx: getTx(ref), data: { status: 'pending' } }; // hasil belum pasti, dicek poller
  }
}

async function deposit(userId, amount, channel) {
  const ref = newRef('DEP');
  const body = { ref_id: ref, amount, channel };
  insert(ref, userId, 'deposit', `Top up ${rp(amount)}`, 0, body);
  try {
    const data = await api.post('/deposit', body);
    apply(ref, data, true);
    return data;
  } catch (e) {
    if (e.status >= 400 && e.status < 500) reject(ref, e.message);
    throw e;
  }
}

async function refresh(tx) {
  const kind = KINDS[tx.kind];
  db.prepare('UPDATE tx SET checked_at=? WHERE ref=?').run(Date.now(), tx.ref);
  try {
    let data = await api.get(kind.get(tx.ref, tx));
    if (tx.kind === 'ai' && data.data && !Array.isArray(data.data)) data = data.data;
    return apply(tx.ref, data);
  } catch (e) {
    // Belum tercatat di DITOPUP (timeout saat membuat): kirim ulang dengan ref_id sama
    if (e.status === 404 && tx.status === 'pending' && kind.create) {
      try { return apply(tx.ref, await api.post(kind.create, JSON.parse(tx.body))); }
      catch (e2) {
        if ([400, 402, 404, 422].includes(e2.status)) apply(tx.ref, { status: 'failed', message: e2.message });
      }
    }
    return getTx(tx.ref);
  }
}

// Maks 10 cek per 10 detik supaya jauh di bawah batas 120/menit
let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const rows = db.prepare('SELECT * FROM tx WHERE final=0 AND created_at < ? ORDER BY checked_at LIMIT 10')
      .all(Date.now() - 5000);
    for (const tx of rows) await refresh(tx);
  } finally { polling = false; }
}

module.exports = { rp, sell, newRef, purchase, deposit, apply, refresh, poll, getTx, ownTx, insert, onNotify };
