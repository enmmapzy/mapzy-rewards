// Daily email reports. Sent by SMTP (Gmail, Google Workspace, Titan or any provider).
// If SMTP is not configured, emails are written to data/outbox/ so you can preview them.
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const { db } = require('./db');

const DAY = 864e5;
const inr = n => '₹' + Math.round(n || 0).toLocaleString('en-IN');
const num = n => Math.round(n || 0).toLocaleString('en-IN');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

let transport = null;
function mailer() {
  if (transport !== null) return transport;
  if (!process.env.SMTP_HOST) return (transport = false);
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: +(process.env.SMTP_PORT || 465),
    secure: (process.env.SMTP_PORT || '465') === '465',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
  return transport;
}

function stats(rid, start, end) {
  const q = (sql, ...a) => db.prepare(sql).get(rid, ...a);
  return {
    visits: q(`SELECT COUNT(*) c FROM txns WHERE rid=? AND type='earn' AND at>=? AND at<?`, start, end).c,
    revenue: q(`SELECT COALESCE(SUM(amount),0) s FROM txns WHERE rid=? AND type='earn' AND at>=? AND at<?`, start, end).s,
    joins: q(`SELECT COUNT(*) c FROM txns WHERE rid=? AND type='join' AND at>=? AND at<?`, start, end).c,
    redeems: q(`SELECT COUNT(*) c FROM txns WHERE rid=? AND type='redeem' AND at>=? AND at<?`, start, end).c,
    points: q(`SELECT COALESCE(SUM(pts),0) s FROM txns WHERE rid=? AND pts>0 AND at>=? AND at<?`, start, end).s
  };
}

function buildReport(r, date = new Date()) {
  const start = new Date(date); start.setHours(0, 0, 0, 0);
  const s0 = start.getTime(), s1 = s0 + DAY;
  const today = stats(r.id, s0, s1);
  const week = stats(r.id, s0 - 6 * DAY, s1);
  const totals = db.prepare(`SELECT COUNT(*) members, COALESCE(SUM(spend),0) spend, SUM(visits>1) repeaters, SUM(visits>0) visited FROM members WHERE rid=?`).get(r.id);
  const top = db.prepare(`SELECT m.name, SUM(t.amount) amt, SUM(t.pts) pts FROM txns t JOIN members m ON m.id=t.mid WHERE t.rid=? AND t.type='earn' AND t.at>=? AND t.at<? GROUP BY t.mid ORDER BY amt DESC LIMIT 5`).all(r.id, s0, s1);
  const md = `-${String(new Date(s1).getMonth() + 1).padStart(2, '0')}-${String(new Date(s1).getDate()).padStart(2, '0')}`;
  const bdays = db.prepare(`SELECT name, phone FROM members WHERE rid=? AND bday LIKE ?`).all(r.id, '%' + md);
  const repeat = totals.visited ? Math.round((totals.repeaters / totals.visited) * 100) : 0;
  const dateStr = start.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  const kpi = (v, l) => `<td style="padding:14px;background:#f1faf5;border-radius:12px;text-align:left;vertical-align:top"><div style="font-size:24px;font-weight:800;color:#0b1a12">${v}</div><div style="font-size:13px;color:#4a5d52">${l}</div></td>`;
  const html = `<!doctype html><html><body style="margin:0;background:#eef3f0;font-family:Arial,Helvetica,sans-serif;color:#0b1a12">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:16px;overflow:hidden">
<tr><td style="background:#07140d;padding:22px 26px;color:#fff">
<div style="font-size:26px;font-weight:800;letter-spacing:-1px">map<span style="color:#16B269">z</span>y <span style="font-size:13px;background:#16B269;border-radius:99px;padding:3px 10px;vertical-align:middle;letter-spacing:0">Rewards</span></div>
<div style="margin-top:14px;font-size:20px;font-weight:700">${esc(r.name)} — daily report</div>
<div style="font-size:13px;color:#9fb8aa">${esc(dateStr)}</div></td></tr>
<tr><td style="padding:22px 26px">
<div style="font-size:15px;font-weight:700;margin-bottom:10px">Today</div>
<table width="100%" cellspacing="8" cellpadding="0"><tr>${kpi(num(today.visits), 'member visits')}${kpi(inr(today.revenue), 'member revenue')}${kpi(num(today.joins), 'new members')}</tr>
<tr>${kpi(num(today.points), 'points issued')}${kpi(num(today.redeems), 'rewards redeemed')}${kpi(num(totals.members), 'total members')}</tr></table>
<div style="font-size:15px;font-weight:700;margin:22px 0 10px">Last 7 days</div>
<div style="font-size:14px;line-height:1.7">${num(week.visits)} member visits · ${inr(week.revenue)} member revenue · ${num(week.joins)} new members · ${num(week.redeems)} rewards redeemed<br>Repeat guests (2+ visits): <b>${repeat}%</b></div>
${top.length ? `<div style="font-size:15px;font-weight:700;margin:22px 0 6px">Top guests today</div><table width="100%" style="font-size:14px">${top.map(t => `<tr><td style="padding:6px 0;border-top:1px solid #e2e9e5">${esc(t.name)}</td><td align="right" style="border-top:1px solid #e2e9e5">${inr(t.amt)} · +${num(t.pts)} pts</td></tr>`).join('')}</table>` : ''}
${bdays.length ? `<div style="font-size:15px;font-weight:700;margin:22px 0 6px">🎂 Birthdays tomorrow</div><div style="font-size:14px">${bdays.map(b => esc(b.name) + ' (' + esc(b.phone) + ')').join(', ')}</div>` : ''}
<div style="margin-top:26px"><a href="${esc((process.env.BASE_URL || '') + '/r/' + r.slug)}" style="background:#16B269;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700;display:inline-block">Open dashboard</a></div>
</td></tr>
<tr><td style="padding:16px 26px;background:#f6f8f7;font-size:12px;color:#6b7b72">Mapzy Rewards by ENM Technologies Pvt. Ltd. · info@mapzy.ai · You get this because daily reports are switched on in Reports settings.</td></tr>
</table></td></tr></table></body></html>`;
  const subject = `${r.name} · ${num(today.visits)} member visits, ${inr(today.revenue)} today — Mapzy Rewards`;
  return { subject, html, day: dayKey(start) };
}

async function sendReport(r, opts = {}) {
  const to = (opts.to || r.report_emails || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!to.length) throw new Error('No report email set');
  const { subject, html, day } = buildReport(r, opts.date);
  const t = mailer();
  if (!t) {
    const out = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'outbox');
    fs.mkdirSync(out, { recursive: true });
    const f = path.join(out, `${r.slug}-${day}-${Date.now()}.html`);
    fs.writeFileSync(f, html);
    return { day, preview: f, to };
  }
  await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, html });
  return { day, to };
}

// Called every hour: sends each restaurant's report once a day at its chosen hour.
async function runDue(now = new Date()) {
  const hour = now.getHours();
  const rows = db.prepare(`SELECT * FROM restaurants WHERE active=1 AND report_on=1 AND report_hour=? AND report_emails<>''`).all(hour);
  for (const r of rows) {
    const day = dayKey(now);
    if (db.prepare('SELECT 1 FROM report_log WHERE rid=? AND day=?').get(r.id, day)) continue;
    try {
      await sendReport(r, { date: now });
      db.prepare('INSERT OR REPLACE INTO report_log VALUES (?,?,?,?,?)').run(r.id, day, Date.now(), 1, '');
    } catch (e) {
      db.prepare('INSERT OR REPLACE INTO report_log VALUES (?,?,?,?,?)').run(r.id, day, Date.now(), 0, String(e.message).slice(0, 300));
      console.error('Report failed for', r.slug, e.message);
    }
  }
}

module.exports = { buildReport, sendReport, runDue };
