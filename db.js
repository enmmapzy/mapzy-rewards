// Database setup (SQLite). One file holds every restaurant; each row is scoped by restaurant id (rid).
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(dir, { recursive: true });
const db = new Database(path.join(dir, 'mapzy-rewards.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS restaurants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  area TEXT DEFAULT '',
  settings TEXT NOT NULL,              -- JSON: rate, welcome, birthday, rewards[], tiers[]
  report_emails TEXT DEFAULT '',       -- comma separated
  report_hour INTEGER DEFAULT 22,      -- hour of day (restaurant time zone) for the daily report
  report_on INTEGER DEFAULT 1,
  plan TEXT DEFAULT 'trial',
  active INTEGER DEFAULT 1,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rid INTEGER REFERENCES restaurants(id) ON DELETE CASCADE,  -- NULL for Mapzy admins
  email TEXT UNIQUE NOT NULL,
  name TEXT DEFAULT '',
  pass TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','owner','staff')),
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rid INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  name TEXT NOT NULL,
  bday TEXT DEFAULT '',
  points INTEGER DEFAULT 0,
  spend INTEGER DEFAULT 0,
  visits INTEGER DEFAULT 0,
  bday_year INTEGER DEFAULT 0,
  source TEXT DEFAULT 'counter',       -- counter | qr
  joined INTEGER NOT NULL,
  last INTEGER NOT NULL,
  UNIQUE(rid, phone)
);
CREATE TABLE IF NOT EXISTS txns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rid INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  mid INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  type TEXT NOT NULL,                  -- join | earn | redeem | bonus
  pts INTEGER NOT NULL,
  amount INTEGER DEFAULT 0,
  note TEXT DEFAULT '',
  by_user INTEGER,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tx_rid_at ON txns(rid, at);
CREATE INDEX IF NOT EXISTS mem_rid ON members(rid);
CREATE TABLE IF NOT EXISTS report_log (
  rid INTEGER NOT NULL, day TEXT NOT NULL, sent_at INTEGER NOT NULL, ok INTEGER, info TEXT,
  PRIMARY KEY (rid, day)
);
`);

const DEFAULT_SETTINGS = () => ({
  rate: 10, welcome: 50, birthday: 100, color: '#16B269',
  rewards: [
    { id: 'r1', name: 'Free dessert', cost: 150 },
    { id: 'r2', name: 'Free main course', cost: 400 },
    { id: 'r3', name: '₹500 off the bill', cost: 800 }
  ],
  tiers: [
    { name: 'Silver', min: 0, mult: 1 },
    { name: 'Gold', min: 5000, mult: 1.25 },
    { name: 'Platinum', min: 15000, mult: 1.5 }
  ]
});

module.exports = { db, DEFAULT_SETTINGS };
