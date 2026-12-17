const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(process.env.DB_FILE || 'store.db');
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0));
CREATE TABLE IF NOT EXISTS tx (
  ref TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT,
  paid INTEGER NOT NULL DEFAULT 0, refunded INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending', final INTEGER NOT NULL DEFAULT 0,
  body TEXT, result TEXT, checked_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY, user_id TEXT, amount INTEGER, note TEXT, at INTEGER);
`);

for (const sql of ['ALTER TABLE tx ADD COLUMN sk TEXT']) {
  try { db.exec(sql); } catch {} // kolom sudah ada
}

const balance = (id) => db.prepare('SELECT balance FROM users WHERE id=?').get(id)?.balance ?? 0;

// Mengembalikan false bila saldo tidak cukup
function move(id, amount, note) {
  db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run(id);
  const ok = db.prepare('UPDATE users SET balance = balance + ? WHERE id=? AND balance + ? >= 0')
    .run(amount, id, amount).changes === 1;
  if (ok) db.prepare('INSERT INTO ledger (user_id, amount, note, at) VALUES (?,?,?,?)').run(id, amount, note, Date.now());
  return ok;
}

function atomic(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

module.exports = { db, balance, move, atomic };
