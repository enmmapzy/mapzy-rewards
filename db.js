// Database: libSQL (SQLite-compatible). On Vercel use a hosted Turso database (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN);
// locally it falls back to a file in DATA_DIR. The table is still called "restaurants" for backward compatibility —
// it holds every business category.
const { createClient } = require('@libsql/client');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

function localUrl() {
  const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(dir, { recursive: true });
  return 'file:' + path.join(dir, 'mapzy-rewards.db');
}
const url = process.env.TURSO_DATABASE_URL || process.env.DATABASE_URL || (process.env.VERCEL ? null : localUrl());
if (!url) throw new Error('TURSO_DATABASE_URL is not set. On Vercel, connect a Turso database (Storage → Turso) or add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN.');
const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || process.env.DATABASE_AUTH_TOKEN });

// Small helper so the rest of the code reads like plain SQL: db.get / db.all / db.run / db.tx
const args = a => a.map(v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
function wrap(ex) {
  return {
    async all(sql, ...a) { const r = await ex.execute({ sql, args: args(a) }); return r.rows.map(row => Object.fromEntries(r.columns.map((c, i) => [c, row[i]]))); },
    async get(sql, ...a) { return (await this.all(sql, ...a))[0]; },
    async run(sql, ...a) { const r = await ex.execute({ sql, args: args(a) }); return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid != null ? Number(r.lastInsertRowid) : undefined }; }
  };
}
const db = wrap(client);
db.tx = async fn => {
  const t = await client.transaction('write');
  try { const out = await fn(wrap(t)); await t.commit(); return out; }
  catch (e) { try { await t.rollback(); } catch (x) {} throw e; }
  finally { t.close(); }
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS restaurants (
  id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, area TEXT DEFAULT '',
  category TEXT DEFAULT 'restaurant', settings TEXT NOT NULL, report_emails TEXT DEFAULT '', report_hour INTEGER DEFAULT 22,
  report_on INTEGER DEFAULT 1, alert_email INTEGER DEFAULT 1, alert_sms INTEGER DEFAULT 1, plan TEXT DEFAULT 'trial',
  active INTEGER DEFAULT 1, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rid INTEGER REFERENCES restaurants(id) ON DELETE CASCADE, email TEXT UNIQUE NOT NULL,
  name TEXT DEFAULT '', pass TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','owner','staff')), created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT UNIQUE NOT NULL, email TEXT DEFAULT '', name TEXT DEFAULT '',
  token TEXT UNIQUE NOT NULL, email_ok INTEGER DEFAULT 1, sms_ok INTEGER DEFAULT 1, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rid INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  cid INTEGER REFERENCES customers(id), phone TEXT NOT NULL, email TEXT DEFAULT '', name TEXT NOT NULL, bday TEXT DEFAULT '',
  points INTEGER DEFAULT 0, spend INTEGER DEFAULT 0, visits INTEGER DEFAULT 0, bday_year INTEGER DEFAULT 0,
  source TEXT DEFAULT 'counter', joined INTEGER NOT NULL, last INTEGER NOT NULL, UNIQUE(rid, phone)
);
CREATE TABLE IF NOT EXISTS txns (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rid INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  mid INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE, type TEXT NOT NULL, pts INTEGER NOT NULL,
  amount INTEGER DEFAULT 0, note TEXT DEFAULT '', by_user INTEGER, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tx_rid_at ON txns(rid, at);
CREATE INDEX IF NOT EXISTS tx_mid ON txns(mid, at);
CREATE INDEX IF NOT EXISTS mem_rid ON members(rid);
CREATE TABLE IF NOT EXISTS report_log (rid INTEGER NOT NULL, day TEXT NOT NULL, sent_at INTEGER NOT NULL, ok INTEGER, info TEXT, PRIMARY KEY (rid, day));
CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, cid INTEGER, rid INTEGER, event TEXT, channel TEXT, recipient TEXT, status TEXT, info TEXT, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS notif_rid ON notifications(rid, at);
CREATE TABLE IF NOT EXISTS otps (key TEXT PRIMARY KEY, hash TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER DEFAULT 0);
`;

function newToken() { return crypto.randomBytes(18).toString('base64url'); }

// Creates tables on first run and upgrades databases made by older versions. Runs once per server start.
db.ready = (async () => {
  await client.executeMultiple(SCHEMA);
  const cols = async t => (await db.all(`PRAGMA table_info(${t})`)).map(c => c.name);
  const addCol = async (t, c, def) => { if (!(await cols(t)).includes(c)) await client.execute(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
  await addCol('restaurants', 'category', "TEXT DEFAULT 'restaurant'");
  await addCol('restaurants', 'alert_email', 'INTEGER DEFAULT 1');
  await addCol('restaurants', 'alert_sms', 'INTEGER DEFAULT 1');
  await addCol('members', 'email', "TEXT DEFAULT ''");
  await addCol('members', 'cid', 'INTEGER REFERENCES customers(id)');
  await client.execute('CREATE INDEX IF NOT EXISTS mem_cid ON members(cid)');
  for (const m of await db.all('SELECT * FROM members WHERE cid IS NULL')) {
    let c = await db.get('SELECT id FROM customers WHERE phone=?', m.phone);
    if (!c) c = { id: (await db.run('INSERT INTO customers (phone,email,name,token,created) VALUES (?,?,?,?,?)', m.phone, m.email || '', m.name, newToken(), m.joined)).lastInsertRowid };
    await db.run('UPDATE members SET cid=? WHERE id=?', c.id, m.id);
  }
})();

// ---- business categories: wording and a starter rewards menu for each ----
const CATEGORIES = {
  restaurant: { label: 'Restaurant', icon: '🍽️', rate: 10, rewards: [['Free dessert', 150], ['Free main course', 400], ['₹500 off the bill', 800]] },
  cafe: { label: 'Café & bakery', icon: '☕', rate: 10, rewards: [['Free coffee', 120], ['Free sandwich or cake', 250], ['₹300 off', 500]] },
  salon: { label: 'Salon', icon: '💇', rate: 10, rewards: [['Free hair wash & blow-dry', 200], ['Free hair spa', 500], ['₹1,000 off any service', 900]] },
  spa: { label: 'Spa & wellness', icon: '🧖', rate: 8, rewards: [['Free foot massage (20 min)', 250], ['Free head massage', 400], ['₹1,500 off a session', 1000]] },
  gym: { label: 'Gym & fitness', icon: '🏋️', rate: 5, rewards: [['Free protein shake', 100], ['Free personal-training session', 400], ['1 month free', 1500]] },
  jewellery: { label: 'Jewellery', icon: '💍', rate: 1, rewards: [['Free jewellery cleaning', 100], ['Silver coin', 500], ['₹5,000 off making charges', 1500]] },
  fashion: { label: 'Fashion & retail', icon: '👗', rate: 5, rewards: [['₹200 voucher', 150], ['₹500 voucher', 350], ['₹1,500 voucher', 900]] },
  grocery: { label: 'Grocery & supermarket', icon: '🛒', rate: 2, rewards: [['₹50 off', 100], ['₹150 off', 250], ['₹500 off', 750]] },
  pharmacy: { label: 'Pharmacy & clinic', icon: '💊', rate: 2, rewards: [['₹50 off', 100], ['Free health check-up', 400], ['₹500 off', 800]] },
  hotel: { label: 'Hotel & stay', icon: '🏨', rate: 2, rewards: [['Free breakfast for two', 300], ['Free late check-out', 500], ['Free night stay', 2500]] },
  services: { label: 'Services & repairs', icon: '🛠️', rate: 5, rewards: [['₹100 off', 100], ['Free inspection', 300], ['₹1,000 off', 800]] },
  other: { label: 'Other', icon: '⭐', rate: 10, rewards: [['₹100 off', 150], ['₹300 off', 400], ['₹750 off', 800]] }
};
const DEFAULT_SETTINGS = (category = 'restaurant') => {
  const c = CATEGORIES[category] || CATEGORIES.other;
  return {
    rate: c.rate, welcome: 50, birthday: 100, color: '#16B269',
    rewards: c.rewards.map(([name, cost], i) => ({ id: 'r' + (i + 1), name, cost })),
    tiers: [{ name: 'Silver', min: 0, mult: 1 }, { name: 'Gold', min: 5000, mult: 1.25 }, { name: 'Platinum', min: 15000, mult: 1.5 }]
  };
};

module.exports = { db, client, DEFAULT_SETTINGS, CATEGORIES, newToken };
