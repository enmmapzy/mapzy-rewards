// Mapzy Rewards — multi-restaurant loyalty SaaS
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
const { db, DEFAULT_SETTINGS } = require('./db');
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
  if (!r) return bad(res, 'Restaurant not found', 404);
  if (req.user.role !== 'admin' && req.user.rid !== r.id) return bad(res, 'You do not have access to this restaurant', 403);
  if (!r.active && req.user.role !== 'admin') return bad(res, 'This restaurant account is paused. Contact Mapzy at info@mapzy.ai.', 403);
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
    redirect = '/r/' + r.slug;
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
  const rows = db.prepare(`SELECT r.id, r.slug, r.name, r.area, r.plan, r.active, r.created, r.report_emails,
      (SELECT COUNT(*) FROM members m WHERE m.rid=r.id) members,
      (SELECT COUNT(*) FROM txns t WHERE t.rid=r.id AND t.type='earn' AND t.at>=?) visits30,
      (SELECT COALESCE(SUM(amount),0) FROM txns t WHERE t.rid=r.id AND t.type='earn' AND t.at>=?) revenue30,
      (SELECT email FROM users u WHERE u.rid=r.id AND u.role='owner' LIMIT 1) owner_email
    FROM restaurants r ORDER BY r.created DESC`).all(since, since);
  res.json({ restaurants: rows, base: BASE_URL });
});
app.post('/api/admin/restaurants', needLogin, needAdmin, (req, res) => {
  const { name, area = '', ownerName = '', plan = 'trial' } = req.body;
  const ownerEmail = String(req.body.ownerEmail || '').trim().toLowerCase();
  const ownerPassword = String(req.body.ownerPassword || '');
  if (!String(name || '').trim()) return bad(res, 'Restaurant name is required');
  if (!/^\S+@\S+\.\S+$/.test(ownerEmail)) return bad(res, 'Enter a valid owner email');
  if (ownerPassword.length < 8) return bad(res, 'Owner password needs at least 8 characters');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(ownerEmail)) return bad(res, 'That email already has a login');
  let slug = slugify(req.body.slug || name), base = slug, i = 2;
  while (db.prepare('SELECT 1 FROM restaurants WHERE slug=?').get(slug)) slug = `${base}-${i++}`;
  const tx = db.transaction(() => {
    const r = db.prepare(`INSERT INTO restaurants (slug,name,area,settings,report_emails,plan,created) VALUES (?,?,?,?,?,?,?)`)
      .run(slug, name.trim(), area.trim(), JSON.stringify(DEFAULT_SETTINGS()), ownerEmail, plan, now());
    db.prepare(`INSERT INTO users (rid,email,name,pass,role,created) VALUES (?,?,?,?,?,?)`).run(r.lastInsertRowid, ownerEmail, ownerName, bcrypt.hashSync(ownerPassword, 10), 'owner', now());
    return r.lastInsertRowid;
  });
  const id = tx();
  res.json({ id, slug, dashboard: `${BASE_URL}/r/${slug}`, guest: `${BASE_URL}/g/${slug}` });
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
  res.json({ restaurant: { ...r, settings }, members, txns, me: publicUser(req.user), base: BASE_URL });
});

const getMember = (rid, phone) => db.prepare('SELECT * FROM members WHERE rid=? AND phone=?').get(rid, phone);
function join(r, phone, name, bday, source, byUser) {
  const s = r.settings, t = now();
  const info = db.prepare(`INSERT INTO members (rid,phone,name,bday,points,joined,last,source) VALUES (?,?,?,?,?,?,?,?)`)
    .run(r.id, phone, String(name || 'Guest').trim().slice(0, 50) || 'Guest', /^\d{4}-\d{2}-\d{2}$/.test(bday || '') ? bday : '', s.welcome, t, t, source);
  db.prepare(`INSERT INTO txns (rid,mid,type,pts,note,by_user,at) VALUES (?,?,?,?,?,?,?)`).run(r.id, info.lastInsertRowid, 'join', s.welcome, 'Welcome bonus', byUser, t);
  return db.prepare('SELECT * FROM members WHERE id=?').get(info.lastInsertRowid);
}

R.post('/members', (req, res) => {
  const phone = cleanPhone(req.body.phone);
  if (!validPhone(phone)) return bad(res, 'Enter a valid 10-digit mobile number');
  if (getMember(req.r.id, phone)) return bad(res, 'This number is already a member');
  res.json({ member: db.transaction(() => join(req.r, phone, req.body.name, req.body.bday, 'counter', req.user.id))() });
});

R.post('/earn', (req, res) => {
  const m = getMember(req.r.id, cleanPhone(req.body.phone));
  const bill = Math.round(+req.body.bill);
  if (!m) return bad(res, 'Member not found', 404);
  if (!(bill > 0 && bill < 10000000)) return bad(res, 'Enter the bill amount');
  const s = req.r.settings, before = tierOf(s, m.spend), pts = Math.floor(bill / 100 * s.rate * before.mult);
  db.transaction(() => {
    db.prepare('UPDATE members SET points=points+?, spend=spend+?, visits=visits+1, last=? WHERE id=?').run(pts, bill, now(), m.id);
    db.prepare('INSERT INTO txns (rid,mid,type,pts,amount,note,by_user,at) VALUES (?,?,?,?,?,?,?,?)').run(req.r.id, m.id, 'earn', pts, bill, `${before.name} ×${before.mult}`, req.user.id, now());
  })();
  const after = tierOf(s, m.spend + bill);
  res.json({ pts, upgraded: after.name !== before.name ? after.name : null, member: getMember(req.r.id, m.phone) });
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
  res.json({ member: getMember(req.r.id, m.phone) });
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
  res.json({ member: getMember(req.r.id, m.phone) });
});

R.put('/settings', ownerOnly, (req, res) => {
  const s = req.body.settings || {};
  const name = String(req.body.name || '').trim();
  if (!name) return bad(res, 'Restaurant name is required');
  const rewards = (s.rewards || []).filter(x => String(x.name || '').trim()).slice(0, 20)
    .map(x => ({ id: String(x.id || crypto.randomBytes(4).toString('hex')).slice(0, 20), name: String(x.name).trim().slice(0, 60), cost: Math.max(1, Math.round(+x.cost || 1)) }));
  const tiers = (s.tiers || []).slice(0, 5).map((t, i) => ({ name: String(t.name || 'Tier').trim().slice(0, 20), min: i ? Math.max(0, Math.round(+t.min || 0)) : 0, mult: Math.min(5, Math.max(1, +t.mult || 1)) })).sort((a, b) => a.min - b.min);
  if (!rewards.length) return bad(res, 'Add at least one reward');
  if (!tiers.length) return bad(res, 'Add at least one tier');
  tiers[0].min = 0;
  const clean = { rate: Math.min(100, Math.max(1, Math.round(+s.rate || 10))), welcome: Math.max(0, Math.round(+s.welcome || 0)), birthday: Math.max(0, Math.round(+s.birthday || 0)), color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#16B269', rewards, tiers };
  db.prepare('UPDATE restaurants SET name=?, area=?, settings=? WHERE id=?').run(name.slice(0, 80), String(req.body.area || '').slice(0, 100), JSON.stringify(clean), req.r.id);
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

// ---------- guest (public) ----------
app.get('/api/g/:slug', (req, res) => {
  const r = parseR(db.prepare('SELECT * FROM restaurants WHERE slug=? AND active=1').get(req.params.slug));
  if (!r) return bad(res, 'Not found', 404);
  res.json({ name: r.name, area: r.area, rate: r.settings.rate, welcome: r.settings.welcome, rewards: r.settings.rewards, tiers: r.settings.tiers.map(t => ({ name: t.name, min: t.min, mult: t.mult })) });
});
function guestCard(r, m) {
  const t = tierOf(r.settings, m.spend);
  const history = db.prepare('SELECT type, pts, note, at FROM txns WHERE mid=? ORDER BY at DESC LIMIT 8').all(m.id);
  return { name: m.name.split(' ')[0], points: m.points, visits: m.visits, tier: t.name, spend: m.spend, history };
}
app.post('/api/g/:slug/lookup', limit('guest', 30, 60e3), (req, res) => {
  const r = parseR(db.prepare('SELECT * FROM restaurants WHERE slug=? AND active=1').get(req.params.slug));
  if (!r) return bad(res, 'Not found', 404);
  const m = getMember(r.id, cleanPhone(req.body.phone));
  res.json(m ? { member: guestCard(r, m) } : { member: null });
});
app.post('/api/g/:slug/join', limit('guest-join', 5, 60e3), (req, res) => {
  const r = parseR(db.prepare('SELECT * FROM restaurants WHERE slug=? AND active=1').get(req.params.slug));
  if (!r) return bad(res, 'Not found', 404);
  const phone = cleanPhone(req.body.phone);
  if (!validPhone(phone)) return bad(res, 'Enter a valid 10-digit mobile number');
  if (!String(req.body.name || '').trim()) return bad(res, 'Please enter your name');
  let m = getMember(r.id, phone);
  const src = String(req.body.src || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20);
  if (!m) m = db.transaction(() => join(r, phone, req.body.name, req.body.bday, src ? 'qr:' + src : 'qr', null))();
  res.json({ member: guestCard(r, m) });
});

// ---------- pages ----------
const page = f => (req, res) => res.sendFile(path.join(__dirname, 'public', f));
app.get('/', page('index.html'));
app.get('/admin', page('admin.html'));
app.get('/r/:slug', page('app.html'));
app.get('/g/:slug', page('guest.html'));
app.get('/api/public/r/:slug', (req, res) => {
  const r = db.prepare('SELECT name, area, slug FROM restaurants WHERE slug=?').get(req.params.slug);
  r ? res.json(r) : bad(res, 'Not found', 404);
});
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));
app.use('/api', (req, res) => bad(res, 'Not found', 404));
app.use((err, req, res, next) => { console.error(err); bad(res, 'Something went wrong', 500); });

// ---------- daily reports: check every hour on the hour ----------
cron.schedule('0 * * * *', () => report.runDue().catch(e => console.error(e)), { timezone: process.env.TZ });

if (require.main === module) app.listen(PORT, () => console.log(`Mapzy Rewards running at ${BASE_URL}`));
module.exports = app;
