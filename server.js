// Mapzy Rewards — multi-business loyalty SaaS (restaurants, salons, gyms, jewellers, retail…)
// ENM Technologies Pvt. Ltd.
// Runs on Vercel (exported Express app, one function) or any Node server (`npm start`).
process.env.TZ = process.env.TZ || 'Asia/Kolkata';
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const path = require('path');
const crypto = require('crypto');
const { db, DEFAULT_SETTINGS, CATEGORIES, newToken } = require('./db');
const { notify } = require('./notify');
const report = require('./report');

const PORT = +(process.env.PORT || 3000);
const ON_VERCEL = !!process.env.VERCEL;
if (ON_VERCEL && !process.env.JWT_SECRET) throw new Error('Set JWT_SECRET in Vercel → Settings → Environment Variables (any long random text).');
const SECRET = process.env.JWT_SECRET || (() => { console.warn('⚠ JWT_SECRET not set — using a random one (everyone is logged out on restart).'); return crypto.randomBytes(32).toString('hex'); })();
const BASE_URL = (process.env.BASE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL : `http://localhost:${PORT}`)).replace(/\/$/, '');
process.env.BASE_URL = BASE_URL;
const SMS_ON = () => ['msg91', 'fast2sms', 'twilio'].includes(String(process.env.SMS_PROVIDER || '').toLowerCase());

// ---------- startup: tables + first Mapzy admin ----------
const ready = db.ready.then(async () => {
  if (await db.get(`SELECT 1 FROM users WHERE role='admin'`)) return;
  const email = (process.env.ADMIN_EMAIL || 'admin@mapzy.ai').toLowerCase();
  const pass = process.env.ADMIN_PASSWORD || 'ChangeMe@123';
  await db.run(`INSERT OR IGNORE INTO users (rid,email,name,pass,role,created) VALUES (NULL,?,?,?,?,?)`, email, 'Mapzy Admin', bcrypt.hashSync(pass, 10), 'admin', Date.now());
  console.log(`Created Mapzy admin login: ${email}${process.env.ADMIN_PASSWORD ? '' : ' / ChangeMe@123  (change this!)'}`);
});

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '200kb' }));
app.use(cookieParser());
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'same-origin'); next(); });
app.use((req, res, next) => { ready.then(() => next(), next); });

// ---------- helpers ----------
const a = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);   // async route wrapper
const now = () => Date.now();
const cleanPhone = p => String(p || '').replace(/\D/g, '').slice(-10);
const validPhone = p => /^[6-9]\d{9}$/.test(p);
const validEmail = e => !e || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const slugify = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'business';
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const parseR = r => r && ({ ...r, settings: JSON.parse(r.settings) });
const tierOf = (s, spend) => { let t = s.tiers[0]; for (const x of s.tiers) if ((spend || 0) >= x.min) t = x; return t; };
const publicUser = u => u && { id: u.id, email: u.email, name: u.name, role: u.role, rid: u.rid };
const nextText = (s, pts) => { const nx = [...s.rewards].sort((x, y) => x.cost - y.cost).find(x => x.cost > pts); return nx ? `${(nx.cost - pts).toLocaleString('en-IN')} points to ${nx.name}` : 'Every reward is unlocked 🎉'; };
const getMember = (rid, phone) => db.get('SELECT * FROM members WHERE rid=? AND phone=?', rid, phone);
const getCustomer = id => db.get('SELECT * FROM customers WHERE id=?', id);
const cookieOpts = days => ({ httpOnly: true, sameSite: 'lax', secure: BASE_URL.startsWith('https'), maxAge: days * 864e5 });

// tiny in-memory rate limiter (per IP + bucket; per server instance)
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

// ---------- staff / owner / admin auth ----------
app.use(a(async (req, res, next) => {
  const tok = req.cookies.mz;
  if (tok) { try { const { uid } = jwt.verify(tok, SECRET); req.user = await db.get('SELECT * FROM users WHERE id=?', uid); } catch (e) { /* invalid token */ } }
  next();
}));
const needLogin = (req, res, next) => req.user ? next() : bad(res, 'Please log in', 401);
const needAdmin = (req, res, next) => req.user?.role === 'admin' ? next() : bad(res, 'Mapzy admins only', 403);
const ownerOnly = (req, res, next) => ['admin', 'owner'].includes(req.user.role) ? next() : bad(res, 'Only the owner can change this', 403);
// Loads the business from :slug and checks this user may work on it.
const business = a(async (req, res, next) => {
  const r = parseR(await db.get('SELECT * FROM restaurants WHERE slug=?', req.params.slug));
  if (!r) return bad(res, 'Business not found', 404);
  if (req.user.role !== 'admin' && req.user.rid !== r.id) return bad(res, 'You do not have access to this business', 403);
  if (!r.active && req.user.role !== 'admin') return bad(res, 'This business account is paused. Contact Mapzy at info@mapzy.ai.', 403);
  req.r = r; next();
});

app.post('/api/login', limit('login', 10, 60e3), a(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = await db.get('SELECT * FROM users WHERE email=?', email);
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.pass)) return bad(res, 'Wrong email or password', 401);
  let redirect = '/admin';
  if (u.role !== 'admin') {
    const r = await db.get('SELECT slug FROM restaurants WHERE id=?', u.rid);
    if (!r) return bad(res, 'Business not found', 404);
    redirect = '/b/' + r.slug;
  }
  res.cookie('mz', jwt.sign({ uid: u.id }, SECRET, { expiresIn: '30d' }), cookieOpts(30));
  res.json({ user: publicUser(u), redirect });
}));
app.post('/api/logout', (req, res) => { res.clearCookie('mz'); res.json({ ok: true }); });
app.get('/api/me', (req, res) => res.json({ user: publicUser(req.user) || null }));
app.post('/api/me/password', needLogin, a(async (req, res) => {
  const { current, next: nw } = req.body;
  if (!bcrypt.compareSync(String(current || ''), req.user.pass)) return bad(res, 'Current password is wrong');
  if (String(nw || '').length < 8) return bad(res, 'New password needs at least 8 characters');
  await db.run('UPDATE users SET pass=? WHERE id=?', bcrypt.hashSync(nw, 10), req.user.id);
  res.json({ ok: true });
}));

// ---------- Mapzy admin ----------
app.get('/api/admin/restaurants', needLogin, needAdmin, a(async (req, res) => {
  const since = now() - 30 * 864e5;
  const rows = await db.all(`SELECT r.id, r.slug, r.name, r.area, r.category, r.plan, r.active, r.created, r.report_emails,
      (SELECT COUNT(*) FROM members m WHERE m.rid=r.id) members,
      (SELECT COUNT(*) FROM txns t WHERE t.rid=r.id AND t.type='earn' AND t.at>=?) visits30,
      (SELECT COALESCE(SUM(amount),0) FROM txns t WHERE t.rid=r.id AND t.type='earn' AND t.at>=?) revenue30,
      (SELECT email FROM users u WHERE u.rid=r.id AND u.role='owner' LIMIT 1) owner_email
    FROM restaurants r ORDER BY r.created DESC`, since, since);
  res.json({ restaurants: rows, base: BASE_URL, categories: CATEGORIES });
}));
app.post('/api/admin/restaurants', needLogin, needAdmin, a(async (req, res) => {
  const { name, area = '', ownerName = '', plan = 'trial' } = req.body;
  const category = CATEGORIES[req.body.category] ? req.body.category : 'other';
  const ownerEmail = String(req.body.ownerEmail || '').trim().toLowerCase();
  const ownerPassword = String(req.body.ownerPassword || '');
  if (!String(name || '').trim()) return bad(res, 'Business name is required');
  if (!/^\S+@\S+\.\S+$/.test(ownerEmail)) return bad(res, 'Enter a valid owner email');
  if (ownerPassword.length < 8) return bad(res, 'Owner password needs at least 8 characters');
  if (await db.get('SELECT 1 FROM users WHERE email=?', ownerEmail)) return bad(res, 'That email already has a login');
  let slug = slugify(req.body.slug || name), base = slug, i = 2;
  while (await db.get('SELECT 1 FROM restaurants WHERE slug=?', slug)) slug = `${base}-${i++}`;
  const id = await db.tx(async t => {
    const r = await t.run(`INSERT INTO restaurants (slug,name,area,category,settings,report_emails,plan,created) VALUES (?,?,?,?,?,?,?,?)`,
      slug, name.trim(), String(area).trim(), category, JSON.stringify(DEFAULT_SETTINGS(category)), ownerEmail, plan, now());
    await t.run(`INSERT INTO users (rid,email,name,pass,role,created) VALUES (?,?,?,?,?,?)`, r.lastInsertRowid, ownerEmail, ownerName, bcrypt.hashSync(ownerPassword, 10), 'owner', now());
    return r.lastInsertRowid;
  });
  res.json({ id, slug, dashboard: `${BASE_URL}/b/${slug}`, guest: `${BASE_URL}/g/${slug}` });
}));
app.patch('/api/admin/restaurants/:id', needLogin, needAdmin, a(async (req, res) => {
  const r = await db.get('SELECT * FROM restaurants WHERE id=?', req.params.id);
  if (!r) return bad(res, 'Not found', 404);
  const active = req.body.active === undefined ? r.active : (req.body.active ? 1 : 0);
  const plan = ['trial', 'basic', 'pro', 'enterprise'].includes(req.body.plan) ? req.body.plan : r.plan;
  await db.run('UPDATE restaurants SET active=?, plan=? WHERE id=?', active, plan, r.id);
  res.json({ ok: true });
}));

// ---------- business dashboard API ----------
const R = express.Router({ mergeParams: true });
app.use('/api/r/:slug', needLogin, business, R);

R.get('/data', a(async (req, res) => {
  const since = now() - 120 * 864e5;
  const [members, txns] = await Promise.all([
    db.all('SELECT * FROM members WHERE rid=? ORDER BY last DESC', req.r.id),
    db.all(`SELECT t.*, m.name, m.phone FROM txns t JOIN members m ON m.id=t.mid WHERE t.rid=? AND t.at>=? ORDER BY t.at DESC LIMIT 5000`, req.r.id, since)
  ]);
  const { settings, ...r } = req.r;
  res.json({ restaurant: { ...r, settings }, members, txns, me: publicUser(req.user), base: BASE_URL, categories: CATEGORIES, channels: { email: !!process.env.SMTP_HOST, sms: SMS_ON() }, reportsDaily: ON_VERCEL && process.env.REPORTS_HOURLY !== '1' });
}));

// Finds the shared customer by phone (creating them if new), then makes them a member of this business.
async function join(r, phone, name, email, bday, source, byUser) {
  const s = r.settings, t = now();
  name = String(name || '').trim().slice(0, 50); email = String(email || '').trim().toLowerCase().slice(0, 120);
  const { m, c } = await db.tx(async q => {
    let c = await q.get('SELECT * FROM customers WHERE phone=?', phone);
    if (!c) {
      const id = (await q.run('INSERT INTO customers (phone,email,name,token,created) VALUES (?,?,?,?,?)', phone, email, name || 'Guest', newToken(), t)).lastInsertRowid;
      c = await q.get('SELECT * FROM customers WHERE id=?', id);
    } else if ((email && !c.email) || (name && (!c.name || c.name === 'Guest'))) {
      await q.run('UPDATE customers SET email=?, name=? WHERE id=?', c.email || email, (c.name && c.name !== 'Guest') ? c.name : name, c.id);
      c = await q.get('SELECT * FROM customers WHERE id=?', c.id);
    }
    const mid = (await q.run(`INSERT INTO members (rid,cid,phone,email,name,bday,points,joined,last,source) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      r.id, c.id, phone, email || c.email, name || c.name || 'Guest', /^\d{4}-\d{2}-\d{2}$/.test(bday || '') ? bday : '', s.welcome, t, t, source)).lastInsertRowid;
    await q.run(`INSERT INTO txns (rid,mid,type,pts,note,by_user,at) VALUES (?,?,?,?,?,?,?)`, r.id, mid, 'join', s.welcome, 'Welcome bonus', byUser, t);
    return { m: await q.get('SELECT * FROM members WHERE id=?', mid), c };
  });
  notify('join', { customer: c, business: r, data: { points: s.welcome, balance: m.points, next: nextText(s, m.points) } });
  return { m, c };
}
async function alertFor(r, m, event, data) {
  const c = await getCustomer(m.cid);
  if (c) notify(event, { customer: c, business: r, data: { ...data, balance: m.points, next: nextText(r.settings, m.points) } });
}

R.get('/lookup', a(async (req, res) => {
  const phone = cleanPhone(req.query.phone);
  const m = await getMember(req.r.id, phone);
  if (m) return res.json({ member: m });
  const c = await db.get('SELECT name, email FROM customers WHERE phone=?', phone);
  res.json({ member: null, known: c ? { name: c.name, hasEmail: !!c.email } : null });
}));

R.post('/members', a(async (req, res) => {
  const phone = cleanPhone(req.body.phone);
  if (!validPhone(phone)) return bad(res, 'Enter a valid 10-digit mobile number');
  if (!validEmail(String(req.body.email || '').trim())) return bad(res, 'That email doesn\'t look right');
  if (await getMember(req.r.id, phone)) return bad(res, 'This number is already a member');
  const { m } = await join(req.r, phone, req.body.name, req.body.email, req.body.bday, 'counter', req.user.id);
  res.json({ member: m });
}));

R.post('/earn', a(async (req, res) => {
  const m = await getMember(req.r.id, cleanPhone(req.body.phone));
  const bill = Math.round(+req.body.bill);
  if (!m) return bad(res, 'Member not found', 404);
  if (!(bill > 0 && bill < 10000000)) return bad(res, 'Enter the purchase amount');
  const s = req.r.settings, before = tierOf(s, m.spend), pts = Math.floor(bill / 100 * s.rate * before.mult);
  await db.tx(async q => {
    await q.run('UPDATE members SET points=points+?, spend=spend+?, visits=visits+1, last=? WHERE id=?', pts, bill, now(), m.id);
    await q.run('INSERT INTO txns (rid,mid,type,pts,amount,note,by_user,at) VALUES (?,?,?,?,?,?,?,?)', req.r.id, m.id, 'earn', pts, bill, `${before.name} ×${before.mult}`, req.user.id, now());
  });
  const after = tierOf(s, m.spend + bill), upgraded = after.name !== before.name ? after.name : null;
  const fresh = await getMember(req.r.id, m.phone);
  await alertFor(req.r, fresh, 'earn', { points: pts, amount: bill, upgraded });
  res.json({ pts, upgraded, member: fresh });
}));

R.post('/redeem', a(async (req, res) => {
  const m = await getMember(req.r.id, cleanPhone(req.body.phone));
  const rw = req.r.settings.rewards.find(x => x.id === req.body.rewardId);
  if (!m || !rw) return bad(res, 'Member or reward not found', 404);
  const ok = await db.tx(async q => {
    const u = await q.run('UPDATE members SET points=points-? WHERE id=? AND points>=?', rw.cost, m.id, rw.cost);
    if (!u.changes) return false;
    await q.run('INSERT INTO txns (rid,mid,type,pts,note,by_user,at) VALUES (?,?,?,?,?,?,?)', req.r.id, m.id, 'redeem', -rw.cost, rw.name, req.user.id, now());
    return true;
  });
  if (!ok) return bad(res, 'Not enough points');
  const fresh = await getMember(req.r.id, m.phone);
  await alertFor(req.r, fresh, 'redeem', { points: rw.cost, reward: rw.name });
  res.json({ member: fresh });
}));

R.post('/bonus', a(async (req, res) => {
  const m = await getMember(req.r.id, cleanPhone(req.body.phone));
  if (!m) return bad(res, 'Member not found', 404);
  const y = new Date().getFullYear();
  if (!m.bday || +m.bday.slice(5, 7) !== new Date().getMonth() + 1) return bad(res, 'Birthday bonus is only for the birthday month');
  if (m.bday_year === y) return bad(res, 'Birthday bonus already given this year');
  const b = req.r.settings.birthday;
  await db.tx(async q => {
    await q.run('UPDATE members SET points=points+?, bday_year=? WHERE id=?', b, y, m.id);
    await q.run('INSERT INTO txns (rid,mid,type,pts,note,by_user,at) VALUES (?,?,?,?,?,?,?)', req.r.id, m.id, 'bonus', b, 'Birthday bonus', req.user.id, now());
  });
  const fresh = await getMember(req.r.id, m.phone);
  await alertFor(req.r, fresh, 'bonus', { points: b });
  res.json({ member: fresh });
}));

R.get('/notifications', a(async (req, res) => res.json({ log: await db.all('SELECT event, channel, recipient, status, info, at FROM notifications WHERE rid=? ORDER BY at DESC LIMIT 50', req.r.id) })));

R.put('/settings', ownerOnly, a(async (req, res) => {
  const s = req.body.settings || {};
  const name = String(req.body.name || '').trim();
  if (!name) return bad(res, 'Business name is required');
  const category = CATEGORIES[req.body.category] ? req.body.category : req.r.category;
  const rewards = (s.rewards || []).filter(x => String(x.name || '').trim()).slice(0, 20)
    .map(x => ({ id: String(x.id || crypto.randomBytes(4).toString('hex')).slice(0, 20), name: String(x.name).trim().slice(0, 60), cost: Math.max(1, Math.round(+x.cost || 1)) }));
  const tiers = (s.tiers || []).slice(0, 5).map((t, i) => ({ name: String(t.name || 'Tier').trim().slice(0, 20), min: i ? Math.max(0, Math.round(+t.min || 0)) : 0, mult: Math.min(5, Math.max(1, +t.mult || 1)) })).sort((x, y) => x.min - y.min);
  if (!rewards.length) return bad(res, 'Add at least one reward');
  if (!tiers.length) return bad(res, 'Add at least one tier');
  tiers[0].min = 0;
  const clean = { rate: Math.min(100, Math.max(1, Math.round(+s.rate || 10))), welcome: Math.max(0, Math.round(+s.welcome || 0)), birthday: Math.max(0, Math.round(+s.birthday || 0)), color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#16B269', rewards, tiers };
  await db.run('UPDATE restaurants SET name=?, area=?, category=?, settings=?, alert_email=?, alert_sms=? WHERE id=?',
    name.slice(0, 80), String(req.body.area || '').slice(0, 100), category, JSON.stringify(clean), req.body.alert_email === false ? 0 : 1, req.body.alert_sms === false ? 0 : 1, req.r.id);
  res.json({ ok: true, settings: clean });
}));

R.put('/reports', ownerOnly, a(async (req, res) => {
  const emails = String(req.body.emails || '').split(/[,\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
  if (emails.some(e => !/^\S+@\S+\.\S+$/.test(e))) return bad(res, 'One of the emails is not valid');
  const hour = Math.min(23, Math.max(0, Math.round(+req.body.hour)));
  await db.run('UPDATE restaurants SET report_emails=?, report_hour=?, report_on=? WHERE id=?', emails.slice(0, 10).join(','), isNaN(hour) ? 22 : hour, req.body.on ? 1 : 0, req.r.id);
  res.json({ ok: true });
}));
R.post('/reports/test', ownerOnly, limit('test-report', 5, 60e3), a(async (req, res) => {
  const r = await db.get('SELECT * FROM restaurants WHERE id=?', req.r.id);
  try { const out = await report.sendReport(r); res.json({ ok: true, to: out.to, preview: !!out.preview }); }
  catch (e) { bad(res, 'Could not send: ' + e.message, 500); }
}));
R.get('/reports/preview', a(async (req, res) => {
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:");
  res.type('html').send((await report.buildReport(await db.get('SELECT * FROM restaurants WHERE id=?', req.r.id))).html);
}));
R.get('/reports/log', a(async (req, res) => res.json({ log: await db.all('SELECT day, sent_at, ok, info FROM report_log WHERE rid=? ORDER BY day DESC LIMIT 14', req.r.id) })));

R.get('/staff', a(async (req, res) => res.json({ staff: await db.all('SELECT id,email,name,role,created FROM users WHERE rid=? ORDER BY role, created', req.r.id) })));
R.post('/staff', ownerOnly, a(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!/^\S+@\S+\.\S+$/.test(email)) return bad(res, 'Enter a valid email');
  if (pw.length < 8) return bad(res, 'Password needs at least 8 characters');
  if (await db.get('SELECT 1 FROM users WHERE email=?', email)) return bad(res, 'That email already has a login');
  await db.run('INSERT INTO users (rid,email,name,pass,role,created) VALUES (?,?,?,?,?,?)', req.r.id, email, String(req.body.name || '').slice(0, 50), bcrypt.hashSync(pw, 10), 'staff', now());
  res.json({ ok: true });
}));
R.delete('/staff/:id', ownerOnly, a(async (req, res) => {
  await db.run(`DELETE FROM users WHERE id=? AND rid=? AND role='staff'`, req.params.id, req.r.id);
  res.json({ ok: true });
}));

// ---------- QR codes (public: they only contain the public customer link) ----------
app.get('/qr/:slug.:ext(png|svg)', a(async (req, res) => {
  const r = await db.get('SELECT slug FROM restaurants WHERE slug=?', req.params.slug);
  if (!r) return res.status(404).end();
  const url = `${BASE_URL}/g/${r.slug}${req.query.src ? '?src=' + encodeURIComponent(String(req.query.src).slice(0, 30)) : ''}`;
  const opts = { margin: 2, width: Math.min(2000, Math.max(200, +req.query.size || 800)), color: { dark: /^[0-9a-f]{6}$/i.test(req.query.color || '') ? '#' + req.query.color : '#07140d', light: '#ffffff' }, errorCorrectionLevel: 'M' };
  if (req.query.dl) res.set('Content-Disposition', `attachment; filename="${r.slug}-qr${req.query.src ? '-' + String(req.query.src).replace(/[^\w-]/g, '').slice(0, 30) : ''}.${req.params.ext}"`);
  res.set('Cache-Control', 'public, max-age=86400');
  if (req.params.ext === 'svg') return res.type('image/svg+xml').send(await QRCode.toString(url, { ...opts, type: 'svg' }));
  res.type('png').send(await QRCode.toBuffer(url, opts));
}));

// ---------- customers: one identity, one link, every business ----------
const CSECRET = SECRET + ':customer';
async function customerFromReq(req) { try { const { cid } = jwt.verify(req.cookies.mzc || '', CSECRET); return (await getCustomer(cid)) || null; } catch (e) { return null; } }
const setCustomerCookie = (res, c) => res.cookie('mzc', jwt.sign({ cid: c.id }, CSECRET, { expiresIn: '180d' }), cookieOpts(180));
const hashCode = (k, code) => crypto.createHash('sha256').update(k + ':' + code + ':' + SECRET).digest('hex');
const devCodes = () => !SMS_ON() && !process.env.SMTP_HOST && process.env.NODE_ENV !== 'production';
const findCustomer = raw => raw.includes('@') ? db.get('SELECT * FROM customers WHERE email=? ORDER BY id LIMIT 1', raw) : db.get('SELECT * FROM customers WHERE phone=?', cleanPhone(raw));

// Send a 6-digit code to the customer's phone (or email) — used to open "My rewards" and to prove a number is yours.
app.post('/api/c/otp', limit('otp', 5, 10 * 60e3), a(async (req, res) => {
  const raw = String(req.body.id || '').trim().toLowerCase(), byEmail = raw.includes('@');
  const c = await findCustomer(raw);
  if (!c) return bad(res, byEmail ? 'No rewards found for this email yet' : 'No rewards found for this number yet', 404);
  const code = String(crypto.randomInt(100000, 1000000)), key = 'c' + c.id;
  await db.run('INSERT OR REPLACE INTO otps (key,hash,expires,tries) VALUES (?,?,?,0)', key, hashCode(key, code), now() + 10 * 60e3);
  const via = byEmail || (!SMS_ON() && process.env.SMTP_HOST && c.email) ? 'email' : 'sms';   // no SMS service yet → email the code
  await notify('otp', { customer: c, business: null, data: { otp: code, via } });
  const mask = via === 'email' ? c.email.replace(/^(.).*(@.*)$/, '$1•••$2') : '••••••' + c.phone.slice(-4);
  res.json({ sent: true, to: mask, ...(devCodes() ? { devCode: code } : {}) });
}));
app.post('/api/c/verify', limit('otp-verify', 10, 10 * 60e3), a(async (req, res) => {
  const c = await findCustomer(String(req.body.id || '').trim().toLowerCase());
  if (!c) return bad(res, 'Wrong code');
  const key = 'c' + c.id, o = await db.get('SELECT * FROM otps WHERE key=?', key);
  if (!o || o.expires < now() || o.tries >= 5) return bad(res, 'Code expired — please ask for a new one');
  if (o.hash !== hashCode(key, String(req.body.code || '').trim())) { await db.run('UPDATE otps SET tries=tries+1 WHERE key=?', key); return bad(res, 'Wrong code'); }
  await db.run('DELETE FROM otps WHERE key=?', key);
  setCustomerCookie(res, c); res.json({ ok: true });
}));
app.post('/api/c/logout', (req, res) => { res.clearCookie('mzc'); res.json({ ok: true }); });

app.get('/api/c/me', a(async (req, res) => {
  const c = await customerFromReq(req);
  if (!c) return bad(res, 'Please sign in', 401);
  const rows = await db.all(`SELECT m.id mid, m.points, m.spend, m.visits, m.joined, m.last, r.slug, r.name, r.area, r.category, r.settings FROM members m JOIN restaurants r ON r.id=m.rid WHERE m.cid=? AND r.active=1 ORDER BY m.last DESC`, c.id);
  const memberships = rows.map(x => {
    const s = JSON.parse(x.settings), t = tierOf(s, x.spend), i = s.tiers.indexOf(t), nt = s.tiers[i + 1];
    const rewards = [...s.rewards].sort((p, q) => p.cost - q.cost).map(w => ({ name: w.name, cost: w.cost }));
    return { slug: x.slug, name: x.name, area: x.area, category: x.category, icon: (CATEGORIES[x.category] || CATEGORIES.other).icon, points: x.points, spend: x.spend, visits: x.visits, joined: x.joined, last: x.last, tier: t.name, tierIndex: i, nextTier: nt ? { name: nt.name, need: nt.min - x.spend, mult: nt.mult } : null, rate: s.rate, rewards };
  });
  const ids = rows.map(x => x.mid);
  const activity = ids.length ? await db.all(`SELECT t.type, t.pts, t.amount, t.note, t.at, r.name business, r.category FROM txns t JOIN restaurants r ON r.id=t.rid WHERE t.mid IN (${ids.map(() => '?').join(',')}) ORDER BY t.at DESC LIMIT 30`, ...ids) : [];
  res.json({ customer: { name: c.name, phone: c.phone, email: c.email, email_ok: !!c.email_ok, sms_ok: !!c.sms_ok, link: `${BASE_URL}/c/${c.token}`, since: c.created }, memberships, activity, categories: CATEGORIES });
}));
app.put('/api/c/me', a(async (req, res) => {
  const c = await customerFromReq(req);
  if (!c) return bad(res, 'Please sign in', 401);
  const email = String(req.body.email ?? c.email).trim().toLowerCase();
  if (!validEmail(email)) return bad(res, 'That email doesn\'t look right');
  const name = String(req.body.name ?? c.name).trim().slice(0, 50) || c.name;
  await db.run('UPDATE customers SET name=?, email=?, email_ok=?, sms_ok=? WHERE id=?', name, email, req.body.email_ok ? 1 : 0, req.body.sms_ok ? 1 : 0, c.id);
  await db.run("UPDATE members SET email=? WHERE cid=? AND (email='' OR email=?)", email, c.id, c.email);
  res.json({ ok: true });
}));
// The personal link inside every alert: opens the customer's wallet on any device.
app.get('/c/:token', a(async (req, res) => {
  const c = await db.get('SELECT * FROM customers WHERE token=?', String(req.params.token));
  if (c) setCustomerCookie(res, c);
  res.redirect(c ? '/me' : '/me?expired=1');
}));

// ---------- customer QR page for one business (public) ----------
const activeBiz = async slug => parseR(await db.get('SELECT * FROM restaurants WHERE slug=? AND active=1', slug));
async function guestCard(r, m) {
  const t = tierOf(r.settings, m.spend);
  const history = await db.all('SELECT type, pts, note, at FROM txns WHERE mid=? ORDER BY at DESC LIMIT 8', m.id);
  return { name: m.name.split(' ')[0], points: m.points, visits: m.visits, tier: t.name, spend: m.spend, history };
}
app.get('/api/g/:slug', a(async (req, res) => {
  const r = await activeBiz(req.params.slug);
  if (!r) return bad(res, 'Not found', 404);
  const c = await customerFromReq(req);
  res.json({ name: r.name, area: r.area, category: r.category, icon: (CATEGORIES[r.category] || CATEGORIES.other).icon, rate: r.settings.rate, welcome: r.settings.welcome, rewards: r.settings.rewards, tiers: r.settings.tiers.map(t => ({ name: t.name, min: t.min, mult: t.mult })), me: c ? { phone: c.phone, name: c.name, email: c.email } : null });
}));
// Step 1: customer types their number. New numbers go straight to sign-up; numbers we know need a code first.
app.post('/api/g/:slug/start', limit('guest', 30, 60e3), a(async (req, res) => {
  const r = await activeBiz(req.params.slug);
  if (!r) return bad(res, 'Not found', 404);
  const phone = cleanPhone(req.body.phone);
  if (!validPhone(phone)) return bad(res, 'Enter a valid 10-digit mobile number');
  const me = await customerFromReq(req), known = await db.get('SELECT id FROM customers WHERE phone=?', phone);
  if (me && me.phone === phone) { const m = await getMember(r.id, phone); return res.json(m ? { state: 'card', member: await guestCard(r, m) } : { state: 'join', prefill: { name: me.name, email: me.email } }); }
  res.json({ state: known ? 'verify' : 'join' });
}));
app.get('/api/g/:slug/card', a(async (req, res) => {
  const r = await activeBiz(req.params.slug), c = await customerFromReq(req);
  if (!r || !c) return bad(res, 'Please sign in', 401);
  const m = await getMember(r.id, c.phone);
  res.json(m ? { state: 'card', member: await guestCard(r, m) } : { state: 'join', prefill: { name: c.name, email: c.email } });
}));
app.post('/api/g/:slug/join', limit('guest-join', 5, 60e3), a(async (req, res) => {
  const r = await activeBiz(req.params.slug);
  if (!r) return bad(res, 'Not found', 404);
  const phone = cleanPhone(req.body.phone), email = String(req.body.email || '').trim();
  if (!validPhone(phone)) return bad(res, 'Enter a valid 10-digit mobile number');
  if (!String(req.body.name || '').trim()) return bad(res, 'Please enter your name');
  if (!validEmail(email)) return bad(res, 'That email doesn\'t look right');
  const me = await customerFromReq(req), known = await db.get('SELECT id FROM customers WHERE phone=?', phone);
  if (known && !(me && me.phone === phone)) return bad(res, 'Please verify your number first', 403);
  let m = await getMember(r.id, phone);
  if (!m) {
    const src = String(req.body.src || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20);
    m = (await join(r, phone, req.body.name, email, req.body.bday, src ? 'qr:' + src : 'qr', null)).m;
  }
  setCustomerCookie(res, await getCustomer(m.cid));
  res.json({ state: 'card', member: await guestCard(r, m) });
}));

// ---------- daily reports ----------
// Vercel Cron calls this (see vercel.json). On the Hobby plan it runs once a day and sends every report (?all=1);
// on Pro, schedule it hourly without ?all=1 and each business gets its report at the hour it chose.
app.get('/api/cron/reports', a(async (req, res) => {
  if (process.env.CRON_SECRET && req.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return bad(res, 'Unauthorized', 401);
  await report.runDue(new Date(), req.query.all === '1');
  res.json({ ok: true });
}));

// ---------- pages (on Vercel these are served by vercel.json rewrites from public/) ----------
const page = f => (req, res) => res.sendFile(path.join(__dirname, 'public', f));
app.get('/', page('index.html'));
app.get('/admin', page('admin.html'));
app.get(['/b/:slug', '/r/:slug'], page('app.html'));
app.get('/g/:slug', page('guest.html'));
app.get('/me', page('me.html'));
app.get('/demo', page('demo.html'));
app.get('/api/categories', (req, res) => res.json({ categories: CATEGORIES }));
app.get('/api/public/r/:slug', a(async (req, res) => {
  const r = await db.get('SELECT name, area, slug, category FROM restaurants WHERE slug=?', req.params.slug);
  r ? res.json(r) : bad(res, 'Not found', 404);
}));
if (!ON_VERCEL) app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));
app.use('/api', (req, res) => bad(res, 'Not found', 404));
app.use((err, req, res, next) => { console.error(err); bad(res, 'Something went wrong', 500); });

// ---------- running on a normal server ----------
if (require.main === module) {
  // Off Vercel, check every hour on the hour and send each business's report at its chosen time.
  require('node-cron').schedule('0 * * * *', () => report.runDue().catch(e => console.error(e)), { timezone: process.env.TZ });
  app.listen(PORT, () => console.log(`Mapzy Rewards running at ${BASE_URL}`));
}
module.exports = app;
