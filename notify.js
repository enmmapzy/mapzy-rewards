// Customer alerts: instant email + SMS on enrolment, points earned, rewards redeemed, bonuses and OTP codes.
// Email: any SMTP (Titan, Gmail, Google Workspace…). SMS: MSG91, Fast2SMS or Twilio — chosen with SMS_PROVIDER.
// With nothing configured, messages are only logged (and saved to DATA_DIR/outbox for email) so you can test.
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const { db } = require('./db');

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Math.round(n || 0).toLocaleString('en-IN');
const base = () => process.env.BASE_URL || '';
const outbox = () => { const d = process.env.VERCEL ? '/tmp/outbox' : path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'outbox'); fs.mkdirSync(d, { recursive: true }); return d; };

/* ---------------- email ---------------- */
let transport = null;
function mailer() {
  if (transport !== null) return transport;
  if (!process.env.SMTP_HOST) return (transport = false);
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 465), secure: (process.env.SMTP_PORT || '465') === '465',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
  return transport;
}
async function sendEmail(to, subject, html) {
  const t = mailer();
  if (!t) { const f = path.join(outbox(), `${Date.now()}-${String(to).replace(/[^\w.@-]/g, '_')}.html`); fs.writeFileSync(f, `<!-- To: ${esc(to)} | ${esc(subject)} -->\n` + html); return { preview: f }; }
  await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, html });
  return { sent: true };
}

/* ---------------- SMS ---------------- */
// MSG91 (recommended in India, DLT-approved "Flow" templates): set MSG91_AUTHKEY and one template id per event:
//   MSG91_TEMPLATE_OTP, MSG91_TEMPLATE_JOIN, MSG91_TEMPLATE_EARN, MSG91_TEMPLATE_REDEEM, MSG91_TEMPLATE_BONUS
//   Variables sent to every template: name, business, points, balance, amount, reward, link, otp
// Fast2SMS: set FAST2SMS_KEY (uses the Quick SMS route with plain text; switch to their DLT route for production)
// Twilio: TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM
async function sendSMS(phone, text, event, vars = {}) {
  const p = String(process.env.SMS_PROVIDER || '').toLowerCase();
  const to = '91' + phone;
  if (p === 'msg91') {
    const tpl = process.env['MSG91_TEMPLATE_' + String(event).toUpperCase()];
    if (!tpl) throw new Error('No MSG91 template set for ' + event);
    const r = await fetch('https://control.msg91.com/api/v5/flow/', {
      method: 'POST', headers: { authkey: process.env.MSG91_AUTHKEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: tpl, short_url: '0', recipients: [{ mobiles: to, ...vars }] })
    });
    if (!r.ok) throw new Error('MSG91 ' + r.status + ' ' + (await r.text()).slice(0, 200));
    return { sent: true };
  }
  if (p === 'fast2sms') {
    const r = await fetch('https://www.fast2sms.com/dev/bulkV2', {
      method: 'POST', headers: { authorization: process.env.FAST2SMS_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ route: 'q', message: text, flash: 0, numbers: phone })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.return === false) throw new Error('Fast2SMS ' + (j.message || r.status));
    return { sent: true };
  }
  if (p === 'twilio') {
    const auth = Buffer.from(process.env.TWILIO_SID + ':' + process.env.TWILIO_TOKEN).toString('base64');
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
      method: 'POST', headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: '+' + to, From: process.env.TWILIO_FROM, Body: text })
    });
    if (!r.ok) throw new Error('Twilio ' + r.status);
    return { sent: true };
  }
  fs.appendFileSync(path.join(outbox(), 'sms.log'), `${new Date().toISOString()} ${to} [${event}] ${text}\n`);
  return { preview: true };
}
const smsReady = () => ['msg91', 'fast2sms', 'twilio'].includes(String(process.env.SMS_PROVIDER || '').toLowerCase());

/* ---------------- templates ---------------- */
function emailLayout(title, inner, c) {
  const link = c ? `${base()}/c/${c.token}` : `${base()}/me`;
  return `<!doctype html><html><body style="margin:0;background:#eef3f0;font-family:Arial,Helvetica,sans-serif;color:#0b1a12">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;border-radius:16px;overflow:hidden">
<tr><td style="background:#07140d;padding:20px 24px"><img src="${base()}/mapzy-logo.png" width="150" alt="mapzy — be found · be chosen" style="display:block;border:0"></td></tr>
<tr><td style="padding:24px">
<div style="font-size:20px;font-weight:700;margin-bottom:12px">${title}</div>${inner}
<div style="margin-top:22px"><a href="${esc(link)}" style="background:#16B269;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700;display:inline-block">See all my rewards</a></div>
<div style="font-size:13px;color:#5b6b62;margin-top:10px">One link for your points at every Mapzy Rewards business.</div>
</td></tr>
<tr><td style="padding:14px 24px;background:#f6f8f7;font-size:12px;color:#6b7b72">Mapzy Rewards · ENM Technologies Pvt. Ltd. · info@mapzy.ai<br>Don't want these alerts? <a href="${esc(link)}" style="color:#0e7f49">Change alert settings</a>.</td></tr>
</table></td></tr></table></body></html>`;
}
const pointsBox = (biz, balance, extra) => `<table width="100%" cellpadding="0" cellspacing="0" style="background:#07140d;border-radius:14px;color:#fff"><tr><td style="padding:18px 20px">
<div style="font-size:13px;color:#9fb8aa">${esc(biz)}</div><div style="font-size:34px;font-weight:800;margin-top:4px">${num(balance)} <span style="font-size:15px">points</span></div>${extra ? `<div style="font-size:13px;color:#cfe0d6;margin-top:6px">${extra}</div>` : ''}</td></tr></table>`;

function compose(event, d) {
  const first = (d.name || 'there').split(' ')[0];
  const link = `${base()}/c/${d.token}`;
  switch (event) {
    case 'join': return {
      subject: `Welcome to ${d.business} rewards — ${num(d.points)} points added`,
      html: `<p style="font-size:15px;line-height:1.6">Hi ${esc(first)}, you're now a member of <b>${esc(d.business)}</b> rewards. We've added <b>${num(d.points)} welcome points</b>.</p>${pointsBox(d.business, d.balance, d.next ? esc(d.next) : '')}<p style="font-size:14px;line-height:1.6;color:#4a5d52">Just share your mobile number at billing to earn points on every visit.</p>`,
      sms: `Welcome to ${d.business} rewards, ${first}! ${num(d.points)} pts added. Balance ${num(d.balance)} pts. All your rewards: ${link} -Mapzy`
    };
    case 'earn': return {
      subject: `+${num(d.points)} points at ${d.business}${d.upgraded ? ` · you're now ${d.upgraded}!` : ''}`,
      html: `<p style="font-size:15px;line-height:1.6">Hi ${esc(first)}, thanks for visiting <b>${esc(d.business)}</b>. You earned <b>${num(d.points)} points</b> on your ₹${num(d.amount)} bill.${d.upgraded ? ` 🎉 You've moved up to <b>${esc(d.upgraded)}</b> and now earn points faster.` : ''}</p>${pointsBox(d.business, d.balance, d.next ? esc(d.next) : '')}`,
      sms: `+${num(d.points)} pts at ${d.business} on Rs ${num(d.amount)}.${d.upgraded ? ' You are now ' + d.upgraded + '!' : ''} Balance ${num(d.balance)} pts. ${link} -Mapzy`
    };
    case 'redeem': return {
      subject: `You redeemed ${d.reward} at ${d.business}`,
      html: `<p style="font-size:15px;line-height:1.6">Hi ${esc(first)}, enjoy your <b>${esc(d.reward)}</b> at ${esc(d.business)}! ${num(d.points)} points were used.</p>${pointsBox(d.business, d.balance, d.next ? esc(d.next) : '')}`,
      sms: `Enjoy your ${d.reward} at ${d.business}! ${num(d.points)} pts used, balance ${num(d.balance)} pts. ${link} -Mapzy`
    };
    case 'bonus': return {
      subject: `🎂 Happy birthday from ${d.business} — ${num(d.points)} bonus points`,
      html: `<p style="font-size:15px;line-height:1.6">Happy birthday, ${esc(first)}! ${esc(d.business)} added <b>${num(d.points)} bonus points</b> to your card.</p>${pointsBox(d.business, d.balance, d.next ? esc(d.next) : '')}`,
      sms: `Happy birthday ${first}! ${d.business} added ${num(d.points)} bonus pts. Balance ${num(d.balance)} pts. ${link} -Mapzy`
    };
    case 'otp': return {
      subject: `${d.otp} is your Mapzy Rewards code`,
      html: `<p style="font-size:15px;line-height:1.6">Your Mapzy Rewards sign-in code is</p><div style="font-size:34px;font-weight:800;letter-spacing:8px;background:#f1faf5;border-radius:12px;padding:14px 18px;display:inline-block">${esc(d.otp)}</div><p style="font-size:13px;color:#5b6b62">It expires in 10 minutes. If you didn't ask for it, ignore this email.</p>`,
      sms: `${d.otp} is your Mapzy Rewards code. Valid for 10 minutes. Do not share it. -Mapzy`
    };
  }
}

// Fire-and-forget: never slows down the counter. Every attempt is logged in the notifications table.
function notify(event, { customer, business, data }) {
  const d = { ...data, name: customer.name, token: customer.token, business: business ? business.name : '' };
  const m = compose(event, d);
  const log = (channel, recipient, status, info = '') => db.run('INSERT INTO notifications (cid,rid,event,channel,recipient,status,info,at) VALUES (?,?,?,?,?,?,?,?)',
    customer.id || null, business ? business.id : null, event, channel, recipient, status, String(info).slice(0, 300), Date.now()).catch(e => console.error('notify log', e.message));
  const isOtp = event === 'otp';
  const wantEmail = customer.email && (isOtp ? data.via === 'email' : customer.email_ok && (!business || business.alert_email));
  const wantSms = customer.phone && (isOtp ? data.via === 'sms' : customer.sms_ok && (!business || business.alert_sms));
  const jobs = [];
  if (wantEmail) jobs.push(sendEmail(customer.email, m.subject, emailLayout(esc(m.subject), m.html, isOtp ? null : customer))
    .then(r => log('email', customer.email, r.sent ? 'sent' : 'logged'), e => log('email', customer.email, 'failed', e.message)));
  if (wantSms) jobs.push(sendSMS(customer.phone, m.sms, event, { name: (customer.name || '').split(' ')[0], business: d.business, points: String(d.points ?? ''), balance: String(d.balance ?? ''), amount: String(d.amount ?? ''), reward: d.reward || '', link: `${base()}/c/${customer.token}`, otp: d.otp || '' })
    .then(r => log('sms', customer.phone, r.sent ? 'sent' : 'logged'), e => log('sms', customer.phone, 'failed', e.message)));
  const all = Promise.all(jobs).catch(e => console.error('notify', e));
  background(all);
  return all;
}
// On Vercel the function is paused once the response is sent; waitUntil keeps it alive until alerts finish.
function background(p) {
  if (!process.env.VERCEL) return;
  try { require('@vercel/functions').waitUntil(p); } catch (e) { /* not on Vercel */ }
}

module.exports = { notify, sendEmail, mailer, smsReady, compose, emailLayout, background };
