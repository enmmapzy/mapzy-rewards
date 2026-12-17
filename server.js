// Mapzy Rewards — multi-business loyalty SaaS (restaurants, salons, gyms, jewellers, retail…)
// ENM Technologies Pvt. Ltd.
process.env.TZ = process.env.TZ || 'Asia/Kolkata';
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cron = require('node-cron');
const QRCode = require('qrcode');
const path = require('path');
const crypto = require('crypto');
const { db, DEFAULT_SETTINGS, CATEGORIES, newToken } = require('./db');
const { notify } = require('./notify');
const report = require('./report');

const PORT = +(process.env.PORT || 3000);
const SECRET = process.env.JWT_SECRET || (() => { console.warn('⚠ JWT_SECRET not set — using a random one (everyone is logged out on restart).'); return crypto.randomBytes(32).toString('hex'); })();
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
process.env.BASE_URL = BASE_URL;

// ---------- first admin ----------
if (!db.prepare(`SELECT 1 FROM users WHERE role='admin'`).get()) {
  const email = (process.env.ADMIN_EMAIL || 'admin@mapzy.ai').toLowerCase();
  const pass = process.env.ADMIN_PASSWORD || 'ChangeMe@123';
  db.prepare(`INSERT INTO users (rid,email,name,pass,role,created) VALUES (NULL,?,?,?,?,?)`).run(email, 'Mapzy Admin', bcrypt.hashSync(pass, 10), 'admin', Date.now());
  console.log(`Created Mapzy admin login: ${email}${process.env.ADMIN_PASSWORD ? '' : ' / ChangeMe@123  (change this!)'}`);
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '200kb' }));
app.use(cookieParser());
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'same-origin'); next(); });

// ---------- helpers ----------
const now = () => Date.now();
const cleanPhone = p => String(p || '').replace(/\D/g, '').slice(-10);
const validPhone = p => /^[6-9]\d{9}$/.test(p);
const slugify = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'restaurant';
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const parseR = r => r && ({ ...r, settings: JSON.parse(r.settings) });
const tierOf = (s, spend) => { let t = s.tiers[0]; for (const x of s.tiers) if ((spend || 0) >= x.min) t = x; return t; };
const publicUser = u => u && { id: u.id, email: u.email, name: u.name, role: u.role, rid: u.rid };

// tiny in-memory rate limiter (per IP + bucket)
const hits = new Map();
function limit(bucket, max, windowMs) {
  return (req, res, next) => {
    const k = bucket + ':' + req.ip, t = now();
    const h = (hits.get(k) || []).filter(x => t - x < windowMs);
    if (h.length >= max) return bad(res, 'Too many attempts. Please wait a minute and try again.', 429);
    h.push(t); hits.set(k, h); next();
  };
}
setInterval(() => hits.clear(), 10 * 60e3).unref();

// ---------- auth ----------
function auth(req, res, next) {
  const tok = req.cookies.mz;
  if (tok) {
    try {
      const { uid } = jwt.verify(tok, SECRET);
      req.user = db.prepare('SELECT * FROM users WHERE id=?').get(uid);
    } catch (e) { /* invalid token */ }
  }
  next();
}
app.use(auth);
const needLogin = (req, res, next) => req.user ? next() : bad(res, 'Please log in', 401);
const needAdmin = (req, res, next) => req.user?.role === 'admin' ? next() : bad(res, 'Mapzy admins only', 403);

// Loads the restaurant from :slug and checks this user may work on it.
function restaurant(req, res, next) {
  const r = parseR(db.prepare('SELECT * FROM restaurants WHERE slug=?').get(req.params.slug));
  if (!r) return bad(res, 'Business not found', 404);
  if (req.user.role !== 'admin' && req.user.rid !== r.id) return bad(res, 'You do not have access to this business', 403);
  if (!r.active && req.user.role !== 'admin') return bad(res, 'This business account is paused. Contact Mapzy at info@mapzy.ai.', 403);
  req.r = r; next();
}
const ownerOnly = (req, res, next) => ['admin', 'owner'].includes(req.user.role) ? next() : bad(res, 'Only the owner can change this', 403);

app.post('/api/login', limit('login', 10, 60e3), (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.pass)) return bad(res, 'Wrong email or password', 401);
  let redirect = '/admin';
  if (u.role !== 'admin') {
    const r = db.prepare('SELECT slug, active FROM restaurants WHERE id=?').get(u.rid);
    if (!r) return bad(res, 'Restaurant not found', 404);
    redirect = '/b/' + r.slug;
  }
  res.cookie('mz', jwt.sign({ uid: u.id }, SECRET, { expiresIn: '30d' }), { httpOnly: true, sameSite: 'lax', secure: BASE_URL.startsWith('https'), maxAge: 30 * 864e5 });
  res.json({ user: publicUser(u), redirect });
});
app.post('/api/logout', (req, res) => { res.clearCookie('mz'); res.json({ ok: true }); });
app.get('/api/me', (req, res) => res.json({ user: publicUser(req.user) || null }));
app.post('/api/me/password', needLogin, (req, res) => {
  const { current, next: nw } = req.body;
  if (!bcrypt.compareSync(String(current || ''), req.user.pass)) return bad(res, 'Current password is wrong');
  if (String(nw || '').length < 8) return bad(res, 'New password needs at least 8 characters');
  db.prepare('UPDATE users SET pass=? WHERE id=?').run(bcrypt.hashSync(nw, 10), req.user.id);
  res.json({ ok: true });
});

// ---------- Mapzy admin ----------
app.get('/api/admin/restaurants', needLogin, needAdmin, (req, res) => {
  const since = now() - 30 * 864e5;
  const rows = db.prepare(`SELECT r.id, r.slug, r.name, r.area, r.category, r.plan, r.active, r.created, r.report_emails,
      (SELECT COUNT(*) FROM members m WHERE m.rid=r.id) members,
      (SELECT COUNT(*) FROM txns t WHERE t.rid=r.id AND t.type='earn' AND t.at>=?) visits30,
      (SELECT COALESCE(SUM(amount),0) FROM txns t WHERE t.rid=r.id AND t.type='earn' AND t.at>=?) revenue30,
      (SELECT email FROM users u WHERE u.rid=r.id AND u.role='owner' LIMIT 1) owner_email
    FROM restaurants r ORDER BY r.created DESC`).all(since, since);
  res.json({ restaurants: rows, base: BASE_URL, categories: CATEGORIES });
});
app.post('/api/admin/restaurants', needLogin, needAdmin, (req, res) => {
  const { name, area = '', ownerName = '', plan = 'trial' } = req.body;
  const category = CATEGORIES[req.body.category] ? req.body.category : 'other';
  const ownerEmail = String(req.body.ownerEmail || '').trim().toLowerCase();
  const ownerPassword = String(req.body.ownerPassword || '');
  if (!String(name || '').trim()) return bad(res, 'Restaurant name is required');
  if (!/^\S+@\S+\.\S+$/.test(ownerEmail)) return bad(res, 'Enter a valid owner email');
  if (ownerPassword.length < 8) return bad(res, 'Owner password needs at least 8 characters');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(ownerEmail)) return bad(res, 'That email already has a login');
  let slug = slugify(req.body.slug || name), base = slug, i = 2;
  while (db.prepare('SELECT 1 FROM restaurants WHERE slug=?').get(slug)) slug = `${base}-${i++}`;
  const tx = db.transaction(() => {
    const r = db.prepare(`INSERT INTO restaurants (slug,name,area,category,settings,report_emails,plan,created) VALUES (?,?,?,?,?,?,?,?)`)
      .run(slug, name.trim(), area.trim(), category, JSON.stringify(DEFAULT_SETTINGS(category)), ownerEmail, plan, now());
    db.prepare(`INSERT INTO users (rid,email,name,pass,role,created) VALUES (?,?,?,?,?,?)`).run(r.lastInsertRowid, ownerEmail, ownerName, bcrypt.hashSync(ownerPassword, 10), 'owner', now());
    return r.lastInsertRowid;
  });
  const id = tx();
  res.json({ id, slug, dashboard: `${BASE_URL}/b/${slug}`, guest: `${BASE_URL}/g/${slug}` });
});
app.patch('/api/admin/restaurants/:id', needLogin, needAdmin, (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id=?').get(req.params.id);
  if (!r) return bad(res, 'Not found', 404);
  const active = req.body.active === undefined ? r.active : (req.body.active ? 1 : 0);
  const plan = ['trial', 'basic', 'pro', 'enterprise'].includes(req.body.plan) ? req.body.plan : r.plan;
  db.prepare('UPDATE restaurants SET active=?, plan=? WHERE id=?').run(active, plan, r.id);
  res.json({ ok: true });
});

// ---------- restaurant app ----------
const R = express.Router({ mergeParams: true });
app.use('/api/r/:slug', needLogin, restaurant, R);

R.get('/data', (req, res) => {
  const since = now() - 120 * 864e5;
  const members = db.prepare('SELECT * FROM members WHERE rid=? ORDER BY last DESC').all(req.r.id);
  const txns = db.prepare(`SELECT t.*, m.name, m.phone FROM txns t JOIN members m ON m.id=t.mid WHERE t.rid=? AND t.at>=? ORDER BY t.at DESC LIMIT 5000`).all(req.r.id, since);
  const { settings, ...r } = req.r;
  res.json({ restaurant: { ...r, settings }, members, txns, me: publicUser(req.user), base: BASE_URL, categories: CATEGORIES, channels: { email: !!process.env.SMTP_HOST, sms: ['msg91', 'fast2sms', 'twilio'].includes(String(process.env.SMS_PROVIDER || '').toLowerCase()) } });
});

const getMember = (rid, phone) => db.prepare('SELECT * FROM members WHERE rid=? AND phone=?').get(rid, phone);
const getCustomer = id => db.prepare('SELECT * FROM customers WHERE id=?').get(id);
const validEmail = e => !e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const nextText = (s, pts) => { const nx = [...s.rewards].sort((a, b) => a.cost - b.cost).find(x => x.cost > pts); return nx ? `${(nx.cost - pts).toLocaleString('en-IN')} points to ${nx.name}` : 'Every reward is unlocked 🎉'; };

// Finds the shared customer by phone (creating them if new), then makes them a member of this business.
function join(r, phone, name, email, bday, source, byUser) {
  const s = r.settings, t = now();
  name = String(name || '').trim().slice(0, 50); email = String(email || '').trim().toLowerCase().slice(0, 120);
  let c = db.prepare('SELECT * FROM customers WHERE phone=?').get(phone);
  if (!c) c = getCustomer(db.prepare('INSERT INTO customers (phone,email,name,token,created) VALUES (?,?,?,?,?)').run(phone, email, name || 'Guest', newToken(), t).lastInsertRowid);
  else if ((email && !c.email) || (name && (!c.name || c.name === 'Guest'))) { db.prepare('UPDATE customers SET email=?, name=? WHERE id=?').run(c.email || email, (c.name && c.name !== 'Guest') ? c.name : name, c.id); c = getCustomer(c.id); }
  const info = db.prepare(`INSERT INTO members (rid,cid,phone,email,name,bday,points,joined,last,source) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(r.id, c.id, phone, email || c.email, name || c.name || 'Guest', /^\d{4}-\d{2}-\d{2}$/.test(bday || '') ? bday : '', s.welcome, t, t, source);
  db.prepare(`INSERT INTO txns (rid,mid,type,pts,note,by_user,at) VALUES (?,?,?,?,?,?,?)`).run(r.id, info.lastInsertRowid, 'join', s.welcome, 'Welcome bonus', byUser, t);
  const m = db.prepare('SELECT * FROM members WHERE id=?').get(info.lastInsertRowid);
  notify('join', { customer: c, business: r, data: { points: s.welcome, balance: m.points, next: nextText(s, m.points) } });
  return { m, c };
}
const alertFor = (r, m, event, data) => { const c = getCustomer(m.cid); if (c) notify(event, { customer: c, business: r, data: { ...data, balance: m.points, next: nextText(r.settings, m.points) } }); };

R.get('/lookup', (req, res) => {
  const phone = cleanPhone(req.query.phone);
  const m = getMember(req.r.id, phone);
  if (m) return res.json({ member: m });
  const c = db.prepare('SELECT name, email FROM customers WHERE phone=?').get(phone);
  res.json({ member: null, known: c ? { name: c.name, hasEmail: !!c.email } : null });
});

R.post('/members', (req, res) => {
  const phone = cleanPhone(req.body.phone);
  if (!validPhone(phone)) return bad(res, 'Enter a valid 10-digit mobile number');
  if (!validEmail(String(req.body.email || '').trim())) return bad(res, 'That email doesn\'t look right');
  if (getMember(req.r.id, phone)) return bad(res, 'This number is already a member');
  const { m } = db.transaction(() => join(req.r, phone, req.body.name, req.body.email, req.body.bday, 'counter', req.user.id))();
  res.json({ member: m });
});

R.post('/earn', (req, res) => {
  const m = getMember(req.r.id, cleanPhone(req.body.phone));
  const bill = Math.round(+req.body.bill);
  if (!m) return bad(res, 'Member not found', 404);
  if (!(bill > 0 && bill < 10000000)) return bad(res, 'Enter the purchase amount');
  const s = req.r.settings, before = tierOf(s, m.spend), pts = Math.floor(bill / 100 * s.rate * before.mult);
  db.transaction(() => {
    db.prepare('UPDATE members SET points=points+?, spend=spend+?, visits=visits+1, last=? WHERE id=?').run(pts, bill, now(), m.id);
    db.prepare('INSERT INTO txns (rid,mid,type,pts,amount,note,by_user,at) VALUES (?,?,?,?,?,?,?,?)').run(req.r.id, m.id, 'earn', pts, bill, `${before.name} ×${before.mult}`, req.user.id, now());
  })();
  const after = tierOf(s, m.spend + bill), upgraded = after.name !== before.name ? after.name : null;
  const fresh = getMember(req.r.id, m.phone);
  alertFor(req.r, fresh, 'earn', { points: pts, amount: bill, upgraded });
  res.json({ pts, upgraded, member: fresh });
});

R.post('/redeem', (req, res) => {
  const m = getMember(req.r.id, cleanPhone(req.body.phone));
  const rw = req.r.settings.rewards.find(x => x.id === req.body.rewardId);
  if (!m || !rw) return bad(res, 'Member or reward not found', 404);
  const ok = db.transaction(() => {
    const u = db.prepare('UPDATE members SET points=points-? WHERE id=? AND points>=?').run(rw.cost, m.id, rw.cost);
    if (!u.changes) return false;
    db.prepare('INSERT INTO txns (rid,mid,type,pts,note,by_user,at) VALUES (?,?,?,?,?,?,?)').run(req.r.id, m.id, 'redeem', -rw.cost, rw.name, req.user.id, now());
    return true;
  })();
  if (!ok) return bad(res, 'Not enough points');
  const fresh = getMember(req.r.id, m.phone);
  alertFor(req.r, fresh, 'redeem', { points: rw.cost, reward: rw.name });
  res.json({ member: fresh });
});

R.post('/bonus', (req, res) => {
  const m = getMember(req.r.id, cleanPhone(req.body.phone));
  if (!m) return bad(res, 'Member not found', 404);
  const y = new Date().getFullYear();
  if (!m.bday || +m.bday.slice(5, 7) !== new Date().getMonth() + 1) return bad(res, 'Birthday bonus is only for the birthday month');
  if (m.bday_year === y) return bad(res, 'Birthday bonus already given this year');
  const b = req.r.settings.birthday;
  db.transaction(() => {
    db.prepare('UPDATE members SET points=points+?, bday_year=? WHERE id=?').run(b, y, m.id);
    db.prepare('INSERT INTO txns (rid,mid,type,pts,note,by_user,at) VALUES (?,?,?,?,?,?,?)').run(req.r.id, m.id, 'bonus', b, 'Birthday bonus', req.user.id, now());
  })();
  const fresh = getMember(req.r.id, m.phone);
  alertFor(req.r, fresh, 'bonus', { points: b });
  res.json({ member: fresh });
});

R.get('/notifications', (req, res) => res.json({ log: db.prepare('SELECT event, channel, recipient, status, info, at FROM notifications WHERE rid=? ORDER BY at DESC LIMIT 50').all(req.r.id) }));

R.put('/settings', ownerOnly, (req, res) => {
  const s = req.body.settings || {};
  const name = String(req.body.name || '').trim();
  if (!name) return bad(res, 'Business name is required');
  const category = CATEGORIES[req.body.category] ? req.body.category : req.r.category;
  const rewards = (s.rewards || []).filter(x => String(x.name || '').trim()).slice(0, 20)
    .map(x => ({ id: String(x.id || crypto.randomBytes(4).toString('hex')).slice(0, 20), name: String(x.name).trim().slice(0, 60), cost: Math.max(1, Math.round(+x.cost || 1)) }));
  const tiers = (s.tiers || []).slice(0, 5).map((t, i) => ({ name: String(t.name || 'Tier').trim().slice(0, 20), min: i ? Math.max(0, Math.round(+t.min || 0)) : 0, mult: Math.min(5, Math.max(1, +t.mult || 1)) })).sort((a, b) => a.min - b.min);
  if (!rewards.length) return bad(res, 'Add at least one reward');
  if (!tiers.length) return bad(res, 'Add at least one tier');
  tiers[0].min = 0;
  const clean = { rate: Math.min(100, Math.max(1, Math.round(+s.rate || 10))), welcome: Math.max(0, Math.round(+s.welcome || 0)), birthday: Math.max(0, Math.round(+s.birthday || 0)), color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#16B269', rewards, tiers };
  db.prepare('UPDATE restaurants SET name=?, area=?, category=?, settings=?, alert_email=?, alert_sms=? WHERE id=?')
    .run(name.slice(0, 80), String(req.body.area || '').slice(0, 100), category, JSON.stringify(clean), req.body.alert_email === false ? 0 : 1, req.body.alert_sms === false ? 0 : 1, req.r.id);
  res.json({ ok: true, settings: clean });
});

R.put('/reports', ownerOnly, (req, res) => {
  const emails = String(req.body.emails || '').split(/[,\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
  if (emails.some(e => !/^\S+@\S+\.\S+$/.test(e))) return bad(res, 'One of the emails is not valid');
  const hour = Math.min(23, Math.max(0, Math.round(+req.body.hour)));
  db.prepare('UPDATE restaurants SET report_emails=?, report_hour=?, report_on=? WHERE id=?').run(emails.slice(0, 10).join(','), isNaN(hour) ? 22 : hour, req.body.on ? 1 : 0, req.r.id);
  res.json({ ok: true });
});
R.post('/reports/test', ownerOnly, limit('test-report', 5, 60e3), async (req, res) => {
  const r = db.prepare('SELECT * FROM restaurants WHERE id=?').get(req.r.id);
  try {
    const out = await report.sendReport(r);
    res.json({ ok: true, to: out.to, preview: !!out.preview });
  } catch (e) { bad(res, 'Could not send: ' + e.message, 500); }
});
R.get('/reports/preview', (req, res) => {
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  res.type('html').send(report.buildReport(db.prepare('SELECT * FROM restaurants WHERE id=?').get(req.r.id)).html);
});
R.get('/reports/log', (req, res) => res.json({ log: db.prepare('SELECT day, sent_at, ok, info FROM report_log WHERE rid=? ORDER BY day DESC LIMIT 14').all(req.r.id) }));

R.get('/staff', (req, res) => res.json({ staff: db.prepare('SELECT id,email,name,role,created FROM users WHERE rid=? ORDER BY role, created').all(req.r.id) }));
R.post('/staff', ownerOnly, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!/^\S+@\S+\.\S+$/.test(email)) return bad(res, 'Enter a valid email');
  if (pw.length < 8) return bad(res, 'Password needs at least 8 characters');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return bad(res, 'That email already has a login');
  db.prepare('INSERT INTO users (rid,email,name,pass,role,created) VALUES (?,?,?,?,?,?)').run(req.r.id, email, String(req.body.name || '').slice(0, 50), bcrypt.hashSync(pw, 10), 'staff', now());
  res.json({ ok: true });
});
R.delete('/staff/:id', ownerOnly, (req, res) => {
  db.prepare(`DELETE FROM users WHERE id=? AND rid=? AND role='staff'`).run(req.params.id, req.r.id);
  res.json({ ok: true });
});

// ---------- QR codes (public: they only contain the public guest link) ----------
app.get('/qr/:slug.:ext(png|svg)', async (req, res) => {
  const r = db.prepare('SELECT slug FROM restaurants WHERE slug=?').get(req.params.slug);
  if (!r) return res.status(404).end();
  const url = `${BASE_URL}/g/${r.slug}${req.query.src ? '?src=' + encodeURIComponent(String(req.query.src).slice(0, 30)) : ''}`;
  const opts = { margin: 2, width: Math.min(2000, Math.max(200, +req.query.size || 800)), color: { dark: /^[0-9a-f]{6}$/i.test(req.query.color || '') ? '#' + req.query.color : '#07140d', light: '#ffffff' }, errorCorrectionLevel: 'M' };
  if (req.query.dl) res.set('Content-Disposition', `attachment; filename="${r.slug}-qr${req.query.src ? '-' + String(req.query.src).replace(/[^\w-]/g, '').slice(0, 30) : ''}.${req.params.ext}"`);
  if (req.params.ext === 'svg') return res.type('image/svg+xml').send(await QRCode.toString(url, { ...opts, type: 'svg' }));
  res.type('png').send(await QRCode.toBuffer(url, opts));
});

// ---------- customers: one identity, one link, every business ----------
const CSECRET = SECRET + ':customer';
function customerFromReq(req) { try { const { cid } = jwt.verify(req.cookies.mzc || '', CSECRET); return getCustomer(cid) || null; } catch (e) { return null; } }
function setCustomerCookie(res, c) { res.cookie('mzc', jwt.sign({ cid: c.id }, CSECRET, { expiresIn: '180d' }), { httpOnly: true, sameSite: 'lax', secure: BASE_URL.startsWith('https'), maxAge: 180 * 864e5 }); }
const hashCode = (k, code) => crypto.createHash('sha256').update(k + ':' + code + ':' + SECRET).digest('hex');
const devCodes = !['msg91', 'fast2sms', 'twilio'].includes(String(process.env.SMS_PROVIDER || '').toLowerCase()) && !process.env.SMTP_HOST && process.env.NODE_ENV !== 'production';

// Send a 6-digit code to the customer's phone (or email) — used to open "My rewards" and to prove a number is yours.
app.post('/api/c/otp', limit('otp', 5, 10 * 60e3), (req, res) => {
  const raw = String(req.body.id || '').trim().toLowerCase();
  const byEmail = raw.includes('@');
  const c = byEmail ? db.prepare('SELECT * FROM customers WHERE email=? ORDER BY id LIMIT 1').get(raw) : db.prepare('SELECT * FROM customers WHERE phone=?').get(cleanPhone(raw));
  if (!c) return bad(res, byEmail ? 'No rewards found for this email yet' : 'No rewards found for this number yet', 404);
  const code = String(crypto.randomInt(100000, 1000000)), key = 'c' + c.id;
  db.prepare('INSERT OR REPLACE INTO otps (key,hash,expires,tries) VALUES (?,?,?,0)').run(key, hashCode(key, code), now() + 10 * 60e3);
  const smsOn = ['msg91', 'fast2sms', 'twilio'].includes(String(process.env.SMS_PROVIDER || '').toLowerCase());
  const via = byEmail || (!smsOn && process.env.SMTP_HOST && c.email) ? 'email' : 'sms';   // no SMS service yet → email the code
  notify('otp', { customer: c, business: null, data: { otp: code, via } });
  const mask = via === 'email' ? c.email.replace(/^(.).*(@.*)$/, '$1•••$2') : '••••••' + c.phone.slice(-4);
  res.json({ sent: true, to: mask, ...(devCodes ? { devCode: code } : {}) });
});
app.post('/api/c/verify', limit('otp-verify', 10, 10 * 60e3), (req, res) => {
  const raw = String(req.body.id || '').trim().toLowerCase();
  const c = raw.includes('@') ? db.prepare('SELECT * FROM customers WHERE email=? ORDER BY id LIMIT 1').get(raw) : db.prepare('SELECT * FROM customers WHERE phone=?').get(cleanPhone(raw));
  if (!c) return bad(res, 'Wrong code');
  const key = 'c' + c.id, o = db.prepare('SELECT * FROM otps WHERE key=?').get(key);
  if (!o || o.expires < now() || o.tries >= 5) return bad(res, 'Code expired — please ask for a new one');
  if (o.hash !== hashCode(key, String(req.body.code || '').trim())) { db.prepare('UPDATE otps SET tries=tries+1 WHERE key=?').run(key); return bad(res, 'Wrong code'); }
  db.prepare('DELETE FROM otps WHERE key=?').run(key);
  setCustomerCookie(res, c); res.json({ ok: true });
});
app.post('/api/c/logout', (req, res) => { res.clearCookie('mzc'); res.json({ ok: true }); });

app.get('/api/c/me', (req, res) => {
  const c = customerFromReq(req);
  if (!c) return bad(res, 'Please sign in', 401);
  const rows = db.prepare(`SELECT m.id mid, m.points, m.spend, m.visits, m.joined, m.last, r.slug, r.name, r.area, r.category, r.settings FROM members m JOIN restaurants r ON r.id=m.rid WHERE m.cid=? AND r.active=1 ORDER BY m.last DESC`).all(c.id);
  const memberships = rows.map(x => {
    const s = JSON.parse(x.settings), t = tierOf(s, x.spend), i = s.tiers.indexOf(t), nt = s.tiers[i + 1];
    const rewards = [...s.rewards].sort((a, b) => a.cost - b.cost).map(w => ({ name: w.name, cost: w.cost }));
    return { slug: x.slug, name: x.name, area: x.area, category: x.category, icon: (CATEGORIES[x.category] || CATEGORIES.other).icon, points: x.points, spend: x.spend, visits: x.visits, joined: x.joined, last: x.last, tier: t.name, tierIndex: i, nextTier: nt ? { name: nt.name, need: nt.min - x.spend, mult: nt.mult } : null, rate: s.rate, rewards };
  });
  const ids = rows.map(x => x.mid);
  const activity = ids.length ? db.prepare(`SELECT t.type, t.pts, t.amount, t.note, t.at, r.name business, r.category FROM txns t JOIN restaurants r ON r.id=t.rid WHERE t.mid IN (${ids.map(() => '?').join(',')}) ORDER BY t.at DESC LIMIT 30`).all(...ids) : [];
  res.json({ customer: { name: c.name, phone: c.phone, email: c.email, email_ok: !!c.email_ok, sms_ok: !!c.sms_ok, link: `${BASE_URL}/c/${c.token}`, since: c.created }, memberships, activity, categories: CATEGORIES });
});
app.put('/api/c/me', (req, res) => {
  const c = customerFromReq(req);
  if (!c) return bad(res, 'Please sign in', 401);
  const email = String(req.body.email ?? c.email).trim().toLowerCase();
  if (!validEmail(email)) return bad(res, 'That email doesn\'t look right');
  const name = String(req.body.name ?? c.name).trim().slice(0, 50) || c.name;
  db.prepare('UPDATE customers SET name=?, email=?, email_ok=?, sms_ok=? WHERE id=?').run(name, email, req.body.email_ok ? 1 : 0, req.body.sms_ok ? 1 : 0, c.id);
  db.prepare("UPDATE members SET email=? WHERE cid=? AND (email='' OR email=?)").run(email, c.id, c.email);
  res.json({ ok: true });
});
// The personal link inside every alert: opens the customer's dashboard on any device.
app.get('/c/:token', (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE token=?').get(String(req.params.token));
  if (c) setCustomerCookie(res, c);
  res.redirect(c ? '/me' : '/me?expired=1');
});

// ---------- guest page for one business (public) ----------
const activeBiz = slug => parseR(db.prepare('SELECT * FROM restaurants WHERE slug=? AND active=1').get(slug));
app.get('/api/g/:slug', (req, res) => {
  const r = activeBiz(req.params.slug);
  if (!r) return bad(res, 'Not found', 404);
  const c = customerFromReq(req);
  res.json({ name: r.name, area: r.area, category: r.category, icon: (CATEGORIES[r.category] || CATEGORIES.other).icon, rate: r.settings.rate, welcome: r.settings.welcome, rewards: r.settings.rewards, tiers: r.settings.tiers.map(t => ({ name: t.name, min: t.min, mult: t.mult })), me: c ? { phone: c.phone, name: c.name, email: c.email } : null });
});
function guestCard(r, m) {
  const t = tierOf(r.settings, m.spend);
  const history = db.prepare('SELECT type, pts, note, at FROM txns WHERE mid=? ORDER BY at DESC LIMIT 8').all(m.id);
  return { name: m.name.split(' ')[0], points: m.points, visits: m.visits, tier: t.name, spend: m.spend, history };
}
// Step 1: guest types their number. New numbers go straight to sign-up; numbers we know need a code first.
app.post('/api/g/:slug/start', limit('guest', 30, 60e3), (req, res) => {
  const r = activeBiz(req.params.slug);
  if (!r) return bad(res, 'Not found', 404);
  const phone = cleanPhone(req.body.phone);
  if (!validPhone(phone)) return bad(res, 'Enter a valid 10-digit mobile number');
  const me = customerFromReq(req), known = db.prepare('SELECT * FROM customers WHERE phone=?').get(phone);
  if (me && me.phone === phone) { const m = getMember(r.id, phone); return res.json(m ? { state: 'card', member: guestCard(r, m) } : { state: 'join', prefill: { name: me.name, email: me.email } }); }
  res.json({ state: known ? 'verify' : 'join' });
});
app.get('/api/g/:slug/card', (req, res) => {
  const r = activeBiz(req.params.slug), c = customerFromReq(req);
  if (!r || !c) return bad(res, 'Please sign in', 401);
  const m = getMember(r.id, c.phone);
  res.json(m ? { state: 'card', member: guestCard(r, m) } : { state: 'join', prefill: { name: c.name, email: c.email } });
});
app.post('/api/g/:slug/join', limit('guest-join', 5, 60e3), (req, res) => {
  const r = activeBiz(req.params.slug);
  if (!r) return bad(res, 'Not found', 404);
  const phone = cleanPhone(req.body.phone), email = String(req.body.email || '').trim();
  if (!validPhone(phone)) return bad(res, 'Enter a valid 10-digit mobile number');
  if (!String(req.body.name || '').trim()) return bad(res, 'Please enter your name');
  if (!validEmail(email)) return bad(res, 'That email doesn\'t look right');
  const me = customerFromReq(req), known = db.prepare('SELECT id FROM customers WHERE phone=?').get(phone);
  if (known && !(me && me.phone === phone)) return bad(res, 'Please verify your number first', 403);
  let m = getMember(r.id, phone);
  if (!m) {
    const src = String(req.body.src || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20);
    m = db.transaction(() => join(r, phone, req.body.name, email, req.body.bday, src ? 'qr:' + src : 'qr', null))().m;
  }
  setCustomerCookie(res, getCustomer(m.cid));
  res.json({ state: 'card', member: guestCard(r, m) });
});

// ---------- pages ----------
const page = f => (req, res) => res.sendFile(path.join(__dirname, 'public', f));
app.get('/', page('index.html'));
app.get('/admin', page('admin.html'));
app.get(['/b/:slug', '/r/:slug'], page('app.html'));
app.get('/g/:slug', page('guest.html'));
app.get('/me', page('me.html'));
app.get('/demo', page('demo.html'));   // clickable sales walkthrough on sample data
app.get('/api/categories', (req, res) => res.json({ categories: CATEGORIES }));
app.get('/api/public/r/:slug', (req, res) => {
  const r = db.prepare('SELECT name, area, slug, category FROM restaurants WHERE slug=?').get(req.params.slug);
  r ? res.json(r) : bad(res, 'Not found', 404);
});
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));
app.use('/api', (req, res) => bad(res, 'Not found', 404));
app.use((err, req, res, next) => { console.error(err); bad(res, 'Something went wrong', 500); });

// ---------- daily reports: check every hour on the hour ----------
cron.schedule('0 * * * *', () => report.runDue().catch(e => console.error(e)), { timezone: process.env.TZ });

if (require.main === module) app.listen(PORT, () => console.log(`Mapzy Rewards running at ${BASE_URL}`));
module.exports = app;
