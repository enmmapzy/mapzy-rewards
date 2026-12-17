// Business dashboard: /b/<slug>
{
const slug = decodeURIComponent(location.pathname.split('/')[2] || '');
const A = p => '/api/r/' + encodeURIComponent(slug) + p;
let D = null, me = null, view = 'dashboard';
const st = { known: {}, email: '', alog: null, phone: '', bill: '', name: '', bday: '', q: '', seg: 'all', cseg: 'lapsed', tpl: '', draft: null, confirm: null, src: 'table', staff: null, log: null };
const TABS = [['dashboard', 'Dashboard'], ['counter', 'Counter'], ['members', 'Customers'], ['campaigns', 'Campaigns'], ['qr', 'QR codes'], ['reports', 'Reports & alerts', 1], ['program', 'Program', 1], ['team', 'Team']];
const CAT = () => (D.categories[D.restaurant.category] || D.categories.other);
const isOwner = () => me && (me.role === 'owner' || me.role === 'admin');
const S = () => D.restaurant.settings;
const guestUrl = src => D.base + '/g/' + D.restaurant.slug + (src ? '?src=' + encodeURIComponent(src) : '');
const tagCls = t => t.i === 1 ? 't1' : t.i >= 2 ? 't2' : '';

/* ---------- login screen for this restaurant ---------- */
async function loginScreen() {
  let r = null; try { r = await api('/api/public/r/' + encodeURIComponent(slug)); } catch (e) {}
  $('#nav').innerHTML = '';
  $('#main').innerHTML = `<div style="max-width:440px;margin:40px auto"><form class="card" id="lf"><h2>${r ? esc(r.name) : 'Business'} — Rewards</h2><p class="mute small">${r ? esc(r.area) + ' · ' : ''}Log in to the loyalty dashboard.</p>
  <label for="em">Email</label><input id="em" type="email" autocomplete="username" required><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
  <button style="width:100%;margin-top:18px">Log in</button><p class="small mute" style="margin-top:14px">Forgot your password? Ask the business owner or Mapzy support (info@mapzy.ai).</p></form></div>`;
  $('#lf').onsubmit = async e => { e.preventDefault(); try { await api('/api/login', { body: { email: $('#em').value, password: $('#pw').value } }); boot(); } catch (err) { toast(err.message, true); } };
}

/* ---------- data ---------- */
async function load() {
  try { D = await api(A('/data')); me = D.me; }
  catch (e) { if (e.status === 401) return loginScreen(); $('#main').innerHTML = `<div class="empty"><h2>${esc(e.message)}</h2><p><a href="/">Back to login</a></p></div>`; return false; }
  document.title = D.restaurant.name + ' · Mapzy Rewards';
  $('#who').innerHTML = `${esc(me.email)}<br><span class="small">${esc(me.role)} · ${esc(CAT().icon + ' ' + CAT().label)}</span>`;
  $('#out').hidden = false; $('#adm').hidden = me.role !== 'admin';
  return true;
}
async function boot() { if (await load()) route(); }
setInterval(async () => { if (!D || busy() || $('#dlg').innerHTML) return; if (await load()) render(); }, 60000);
const mems = () => D.members;
const txs = () => D.txns;
const byPhone = p => D.members.find(m => m.phone === p);
function upsert(m) { const i = D.members.findIndex(x => x.id === m.id); if (i >= 0) D.members[i] = m; else D.members.unshift(m); }
async function act(path, body, msg) {
  try { const r = await api(A(path), { body }); await load(); render(); if (msg) toast(typeof msg === 'function' ? msg(r) : msg); return r; }
  catch (e) { toast(e.message, true); }
}

/* ---------- segments ---------- */
const thisMonth = () => new Date().getMonth() + 1;
const SEG = {
  all: ['All members', m => true],
  new: ['New (30 days)', m => Date.now() - m.joined < 30 * DAY],
  regular: ['Regulars (3+ visits)', m => m.visits >= 3],
  lapsed: ['Not seen in 30 days', m => Date.now() - m.last > 30 * DAY],
  ready: ['Reward-ready', m => m.points >= Math.min(...S().rewards.map(x => x.cost))],
  birthday: ['Birthday this month', m => m.bday && +m.bday.slice(5, 7) === thisMonth()],
  vip: ['Top tier', m => tierOf(S(), m.spend).i === S().tiers.length - 1],
  qr: ['Joined by QR', m => String(m.source).startsWith('qr')]
};
const PRESETS = {
  lapsed: 'Hi {name}! We miss you at {restaurant} 💚 You have {points} points waiting. Visit this week and earn double points!',
  birthday: 'Happy birthday month, {name}! 🎂 Drop by {restaurant} and we will add birthday bonus points to your card.',
  ready: 'Good news {name} — your {points} points at {restaurant} unlock a free reward. Show your number at the counter on your next visit!',
  vip: '{name}, as a {tier} member of {restaurant} you get early access to our new menu this weekend. Reply to reserve your table.',
  new: 'Welcome to {restaurant} rewards, {name}! You already have {points} points. Every ₹100 you spend earns more.',
  regular: 'Thanks for being a regular at {restaurant}, {name}! You have {points} points — see what you can unlock on your next visit.',
  all: 'Hi {name}, something new is cooking at {restaurant}! You have {points} points on your card.',
  qr: 'Hi {name}, thanks for joining {restaurant} rewards by QR! Your card has {points} points — every bill earns more.'
};
st.tpl = PRESETS.lapsed;

/* ---------- views ---------- */
function vDashboard() {
  const r = D.restaurant, s = S(), M = mems(), T = txs(), now = Date.now();
  const visited = M.filter(m => m.visits > 0), repeat = M.filter(m => m.visits > 1);
  const earn30 = T.filter(t => t.type === 'earn' && now - t.at < 30 * DAY);
  const red = T.filter(t => t.type === 'redeem');
  const new30 = M.filter(m => now - m.joined < 30 * DAY).length;
  const issued = T.filter(t => t.pts > 0).reduce((a, t) => a + t.pts, 0);
  const days = [...Array(14)].map((_, i) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 13 + i); return d.getTime(); });
  const counts = days.map(d => T.filter(t => t.type === 'earn' && t.at >= d && t.at < d + DAY).length); const mx = Math.max(1, ...counts);
  const top = [...M].sort((a, b) => b.spend - a.spend).slice(0, 6);
  const label = { join: 'joined', earn: 'earned', redeem: 'redeemed', bonus: 'birthday bonus' };
  if (!M.length) return `<div class="row between" style="margin-bottom:18px"><div><h1>${esc(r.name)}</h1><div class="mute">${esc(CAT().icon + ' ' + CAT().label)} · ${esc(r.area)}</div></div></div>
   <div class="card empty"><h2>Your loyalty program is ready 🎉</h2><p class="mute">Print your QR code so customers can join, or enrol your first customer at the counter.</p><div class="row" style="justify-content:center"><a class="btn" href="#qr">Get QR code</a><a class="btn ghost" href="#counter">Open counter</a></div></div>`;
  return `<div class="row between" style="margin-bottom:18px"><div><h1>${esc(r.name)}</h1><div class="mute">${esc(CAT().icon + ' ' + CAT().label)} · ${esc(r.area)} · loyalty program since ${fdate(r.created)}</div></div><a class="btn" href="#counter">Open counter</a></div>
  <div class="kpis">
  <div class="kpi hero"><b>${num(M.length)}</b><span>loyalty members · +${new30} in 30 days</span></div>
  <div class="kpi"><b>${visited.length ? Math.round(repeat.length / visited.length * 100) : 0}%</b><span>repeat customers (2+ visits)</span></div>
  <div class="kpi"><b>${inr(earn30.reduce((a, t) => a + t.amount, 0))}</b><span>member sales, 30 days</span></div>
  <div class="kpi"><b>${num(earn30.length)}</b><span>member visits, 30 days</span></div>
  <div class="kpi"><b>${num(red.length)}</b><span>rewards redeemed</span></div>
  <div class="kpi"><b>${num(issued)}</b><span>points issued</span></div></div>
  <div class="grid g2" style="margin-top:16px">
  <div class="card"><h2>Member visits, last 14 days</h2><div class="bars">${counts.map((c, i) => `<div><span>${c || ''}</span><i style="height:${c / mx * 85}%"></i><span>${new Date(days[i]).getDate()}</span></div>`).join('')}</div></div>
  <div class="card"><h2>Members by tier</h2>${s.tiers.map((t, i) => { const c = M.filter(m => tierOf(s, m.spend).i === i).length; return `<div style="margin-top:14px"><div class="row between"><span class="tag ${tagCls({ i })}">${esc(t.name)}</span><b>${c}</b></div><div class="prog light"><i style="width:${M.length ? c / M.length * 100 : 0}%"></i></div></div>`; }).join('')}
  <p class="small mute">Joined by QR: <b>${M.filter(m => String(m.source).startsWith('qr')).length}</b> · at the counter: <b>${M.filter(m => !String(m.source).startsWith('qr')).length}</b></p></div>
  <div class="card"><h2>Top customers</h2><div class="list" style="margin-top:8px">${top.map(m => { const t = tierOf(s, m.spend); return `<div><span><b>${esc(m.name)}</b> <span class="tag ${tagCls(t)}">${esc(t.name)}</span><br><span class="small mute">${m.visits} visits · last ${ago(m.last)}</span></span><b>${inr(m.spend)}</b></div>`; }).join('')}</div></div>
  <div class="card"><h2>Recent activity</h2><div class="list" style="margin-top:8px">${T.slice(0, 7).map(t => `<div><span><b>${esc(t.name)}</b> ${label[t.type] || ''} ${t.type === 'redeem' ? esc(t.note) : ''}<br><span class="small mute">${ago(t.at)}${t.amount ? ' · bill ' + inr(t.amount) : ''}</span></span><b style="color:${t.pts < 0 ? 'var(--mute)' : 'var(--g)'}">${t.pts > 0 ? '+' : ''}${num(t.pts)}</b></div>`).join('') || '<p class="mute">No activity yet.</p>'}</div></div></div>`;
}

function memberCard(m) {
  const s = S(), t = tierOf(s, m.spend), nt = s.tiers[t.i + 1], nx = [...s.rewards].sort((a, b) => a.cost - b.cost).find(x => x.cost > m.points);
  return `<div class="mcard"><div class="row between"><b>${esc(D.restaurant.name)}</b><span class="tag ${tagCls(t)}">${esc(t.name)}</span></div>
  <div style="margin-top:18px" class="small">${esc(m.name)} · ${esc(m.phone.replace(/(\d{5})(\d{5})/, '$1 $2'))}</div>
  <div class="pts">${num(m.points)} <span style="font-size:16px;font-weight:600">points</span></div>
  ${nx ? `<div class="prog"><i style="width:${Math.min(100, m.points / nx.cost * 100)}%"></i></div><div class="small">${num(nx.cost - m.points)} points to ${esc(nx.name)}</div>` : '<div class="small" style="margin-top:10px">🎉 Every reward is unlocked</div>'}
  <div class="small" style="margin-top:8px;color:#a9c4b5">${m.visits} visits · ${inr(m.spend)} spent${nt ? ` · ${inr(nt.min - m.spend)} more to ${esc(nt.name)}` : ''}</div></div>`;
}

function vCounter() {
  const s = S(), ph = cleanPhone(st.phone), m = ph.length === 10 ? byPhone(ph) : null; let right;
  if (ph.length !== 10) right = `<div class="card empty"><h2>Look up a customer</h2><p class="mute">Type the customer's 10-digit mobile number. New customers join in seconds and get ${s.welcome} welcome points.</p></div>`;
  else if (!m) { const k = st.known[ph]; if (k === undefined) { st.known[ph] = null; api(A('/lookup?phone=' + ph)).then(r => { st.known[ph] = r.known || false; if (r.known && !st.name) st.name = r.known.name; const f = document.activeElement && document.activeElement.id; render(true); const el = f && document.getElementById(f); if (el) { el.focus(); if (el.setSelectionRange) try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) {} } }).catch(() => {}); }
   right = `<div class="card"><h2>New customer · ${esc(ph)}</h2><p class="mute">Not a member here yet. Enrol now and they get ${s.welcome} welcome points${k ? ' — <b>already a Mapzy Rewards customer elsewhere</b>, so their points from other businesses show in the same wallet' : ''}.</p>
   <div class="grid g2" style="gap:0 12px"><div><label for="cname">Name</label><input id="cname" value="${esc(st.name)}" autocomplete="off"></div><div><label for="cemail">Email ${k && k.hasEmail ? '(already on file)' : '(for instant alerts)'}</label><input id="cemail" type="email" value="${esc(st.email)}" placeholder="name@gmail.com" autocomplete="off"></div><div><label for="cbday">Birthday (optional)</label><input id="cbday" type="date" value="${esc(st.bday)}"></div></div>
   <p class="small mute">The customer gets a welcome SMS and email with a link to all their rewards.</p>
   <button style="margin-top:6px" data-act="enroll">Enrol customer</button></div>`; }
  else {
    const t = tierOf(s, m.spend), prev = Math.floor((+st.bill || 0) / 100 * s.rate * t.mult);
    const canB = m.bday && +m.bday.slice(5, 7) === thisMonth() && m.bday_year !== new Date().getFullYear();
    right = `${memberCard(m)}
    <div class="card" style="margin-top:14px"><h2>Add this visit</h2><div class="row" style="align-items:flex-end"><div style="flex:1 1 180px"><label for="cbill">Purchase amount (₹)</label><input id="cbill" inputmode="numeric" value="${esc(st.bill)}" placeholder="e.g. 1850"></div><button data-act="earn">Add <span id="prev">${prev}</span> points</button></div>
    <p class="small mute">${s.rate} points per ₹100 · ${esc(t.name)} members earn ×${t.mult}</p>
    ${canB ? `<button class="ghost" data-act="bday">🎂 Birthday month — add ${s.birthday} bonus points</button>` : ''}</div>
    <div class="card" style="margin-top:14px"><h2>Redeem a reward</h2>${[...s.rewards].sort((a, b) => a.cost - b.cost).map(x => `<div class="rw"><span><b>${esc(x.name)}</b><br><span class="small mute">${num(x.cost)} points</span></span><button data-act="redeem" data-id="${esc(x.id)}" ${m.points < x.cost ? 'disabled' : ''}>${st.confirm === x.id ? 'Confirm' : 'Redeem'}</button></div>`).join('')}</div>`;
  }
  return `<div class="grid g2"><div><h1>Counter</h1><p class="mute">Enrol customers, add points on every purchase and redeem rewards. Customers get an instant SMS and email for every update.</p>
  <div class="card"><label for="cphone" style="margin-top:0">Customer mobile number</label><input id="cphone" inputmode="numeric" maxlength="14" placeholder="98XXXXXXXX" value="${esc(st.phone)}" autocomplete="off">
  <div class="chips" style="margin-top:12px">${mems().slice(0, 5).map(m => `<button data-act="pick" data-id="${esc(m.phone)}">${esc(m.name.split(' ')[0])}</button>`).join('')}</div>
  <p class="small mute">Tap a recent customer or type a number.</p></div>
  <div class="card" style="margin-top:14px"><h3>Latest at the counter</h3><div class="list" style="margin-top:8px">${txs().slice(0, 6).map(t => `<div><span>${esc(t.name)} <span class="small mute">· ${esc(t.note)} · ${ago(t.at)}</span></span><b>${t.pts > 0 ? '+' : ''}${num(t.pts)}</b></div>`).join('') || '<p class="mute">Nothing yet.</p>'}</div></div></div>
  <div>${right}</div></div>`;
}

function memberRows() {
  const s = S(), q = st.q.toLowerCase(); const L = mems().filter(SEG[st.seg][1]).filter(m => !q || m.name.toLowerCase().includes(q) || m.phone.includes(q));
  return `<p class="small mute">${L.length} members</p><div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>Mobile</th><th>Email</th><th>Tier</th><th>Points</th><th>Visits</th><th>Spend</th><th>Joined</th><th>Last visit</th><th></th></tr></thead><tbody>${L.map(m => { const t = tierOf(s, m.spend); return `<tr><td><b>${esc(m.name)}</b></td><td>${esc(m.phone)}</td><td>${esc(m.email || '—')}</td><td><span class="tag ${tagCls(t)}">${esc(t.name)}</span></td><td>${num(m.points)}</td><td>${m.visits}</td><td>${inr(m.spend)}</td><td>${fdate(m.joined)}${String(m.source).startsWith('qr') ? ' · QR' : ''}</td><td>${ago(m.last)}</td><td><button class="ghost" data-act="pick" data-id="${esc(m.phone)}" data-go="counter">Open</button></td></tr>`; }).join('')}</tbody></table></div>`;
}
const vMembers = () => `<div class="row between" style="margin-bottom:16px"><h1>Customers</h1><button class="ghost" data-act="csv">Copy as CSV</button></div>
 <div class="card"><div class="grid g2"><div><label for="mq" style="margin-top:0">Search name or mobile</label><input id="mq" value="${esc(st.q)}"></div><div><label for="mseg" style="margin-top:0">Segment</label><select id="mseg">${Object.entries(SEG).map(([k, v]) => `<option value="${k}" ${st.seg === k ? 'selected' : ''}>${esc(v[0])} (${mems().filter(v[1]).length})</option>`).join('')}</select></div></div>
 <div id="mrows" style="margin-top:12px">${memberRows()}</div></div>`;

function campaignList() {
  const r = D.restaurant, s = S(), L = mems().filter(SEG[st.cseg][1]);
  const msg = m => st.tpl.replaceAll('{name}', m.name.split(' ')[0]).replaceAll('{points}', num(m.points)).replaceAll('{restaurant}', r.name).replaceAll('{tier}', tierOf(s, m.spend).name);
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  return { L, txt: L.map(m => m.phone + ' — ' + msg(m)).join('\n'), csv: 'phone,name,message\n' + L.map(m => '91' + m.phone + ',' + q(m.name) + ',' + q(msg(m))).join('\n') };
}
function vCampaigns() {
  const c = campaignList();
  return `<h1>Campaigns</h1><p class="mute">Pick a group of customers, write one message and send it on WhatsApp. Use {name}, {points}, {tier} and {restaurant} to personalise.</p>
  <div class="card"><div class="chips">${Object.entries(SEG).map(([k, v]) => `<button data-act="cseg" data-id="${k}" class="${st.cseg === k ? 'on' : ''}">${esc(v[0])} · ${mems().filter(v[1]).length}</button>`).join('')}</div>
  <label for="ctpl">Message</label><textarea id="ctpl" rows="4">${esc(st.tpl)}</textarea></div>
  <div class="card" style="margin-top:16px"><div class="row between"><h2>${c.L.length} customers will get this</h2><div class="row"><button class="ghost" data-act="copyList">Copy messages</button><button data-act="copyCamp">Copy for WhatsApp sheet</button></div></div>
  <pre id="cout" style="margin-top:12px">${esc(c.txt) || 'No guests in this group yet.'}</pre>
  <p class="small mute">"Copy for WhatsApp sheet" gives phone, name and message columns to paste into a bulk-WhatsApp Google Sheet.</p></div>`;
}

const SOURCES = [['table', 'Table / desk'], ['counter', 'Billing counter'], ['bill', 'Printed bill'], ['menu', 'Menu / brochure'], ['window', 'Shop window'], ['instagram', 'Instagram bio'], ['', 'Plain (no tag)']];
function vQr() {
  const r = D.restaurant, u = guestUrl(st.src), q = '/qr/' + encodeURIComponent(r.slug);
  const qs = (x) => '?' + [st.src ? 'src=' + encodeURIComponent(st.src) : '', x].filter(Boolean).join('&');
  return `<div class="printable"><div class="noprint"><h1>QR codes</h1><p class="mute">Customers scan this code to join ${esc(r.name)} rewards and check their points — no app download needed. Make one QR per place you put it, to see which brings the most sign-ups.</p></div>
  <div class="grid g2 noprint" style="margin-top:16px">
  <div class="card"><h2>1. Where will it go?</h2><div class="chips" style="margin-top:12px">${SOURCES.map(([k, l]) => `<button data-act="src" data-id="${k}" class="${st.src === k ? 'on' : ''}">${l}</button>`).join('')}</div>
  <label>Guest link</label><div class="link"><span>${esc(u)}</span><button class="ghost" data-copy="${esc(u)}">Copy</button></div>
  <h2 style="margin-top:22px">2. Download</h2><div class="row" style="margin-top:12px"><a class="btn" href="${q}.png${qs('size=1200&dl=1')}">Download PNG</a><a class="btn ghost" href="${q}.svg${qs('dl=1')}">Download SVG (for print)</a><button class="ghost" data-act="print">Print table card</button></div>
  <p class="small mute">PNG for WhatsApp, Instagram and screens. SVG stays sharp at any size for your printer or designer.</p></div>
  <div class="qrbox"><img src="${q}.png${qs('size=600')}" alt="QR code for the ${esc(r.name)} guest page"><p class="small mute">Scan with your phone camera to test it</p><a href="${esc(u)}" target="_blank" rel="noopener">Open customer page ↗</a></div></div>
  <h2 class="noprint" style="margin:26px 0 12px">Table card preview</h2>
  <div class="tent"><div style="font-size:13px;color:#9fb8aa">${esc(r.name)}</div><div style="font-size:26px;font-weight:800;margin:6px 0 4px">Scan & earn rewards</div><div style="font-size:14px;color:#cfe0d6;margin-bottom:16px">Join free · get ${S().welcome} points now · ${S().rate} points on every ₹100</div><img src="${q}.png${qs('size=600')}" alt=""><img src="/mapzy-logo.png" alt="mapzy" style="height:40px;width:auto;margin-top:14px"></div>
  ${QR_STATS()}</div>`;
}
function QR_STATS() {
  const M = mems(), qr = M.filter(m => String(m.source).startsWith('qr'));
  const by = {}; qr.forEach(m => { const k = m.source.split(':')[1] || 'plain'; by[k] = (by[k] || 0) + 1; });
  const names = Object.fromEntries(SOURCES.map(([k, l]) => [k || 'plain', l])); const mx = Math.max(1, ...Object.values(by));
  return `<div class="card noprint" style="margin-top:16px"><h2>Sign-ups from QR</h2><p class="mute">${qr.length} of ${M.length} members joined by scanning, ${qr.filter(m => Date.now() - m.joined < 7 * DAY).length} in the last 7 days.</p>
  ${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, c]) => `<div style="margin-top:10px"><div class="row between small"><span>${esc(names[k] || k)}</span><b>${c}</b></div><div class="prog light"><i style="width:${c / mx * 100}%"></i></div></div>`).join('')}</div>`;
}

function vReports() {
  const r = D.restaurant, owner = isOwner();
  const hours = [...Array(24)].map((_, h) => `<option value="${h}" ${r.report_hour === h ? 'selected' : ''}>${((h + 11) % 12) + 1}:00 ${h < 12 ? 'AM' : 'PM'}</option>`).join('');
  return `<h1>Reports & alerts</h1><p class="mute">Every day, a summary of visits, member sales, new members, rewards and top customers lands in your inbox — Gmail, Google Workspace or any email. Below: every alert sent to your customers.</p>
  <div class="grid g2" style="margin-top:16px"><div class="card"><h2>Email settings</h2>
  <label for="re">Send reports to (comma-separated)</label><input id="re" value="${esc(r.report_emails.split(',').join(', '))}" placeholder="owner@gmail.com, manager@gmail.com" ${owner ? '' : 'disabled'}>
  <label for="rh">Send every day at</label><select id="rh" ${owner ? '' : 'disabled'}>${hours}</select>
  ${D.reportsDaily ? '<p class="small mute">Reports currently go out once a day at about 10 PM IST for every business.</p>' : ''}<label class="switch" style="margin-top:16px"><input type="checkbox" id="ron" ${r.report_on ? 'checked' : ''} ${owner ? '' : 'disabled'}> Daily report is on</label>
  ${owner ? `<div class="row" style="margin-top:18px"><button data-act="saveRep">Save</button><button class="ghost" data-act="testRep">Send a test report now</button></div>` : '<p class="small mute">Only the owner can change report settings.</p>'}
  <h3 style="margin-top:24px">Recently sent</h3><div class="list" id="rlog" style="margin-top:6px"><p class="mute small">Loading…</p></div></div>
  <div><h3 style="margin-bottom:10px">Today's report preview</h3><iframe class="preview" title="Report preview" src="${A('/reports/preview')}"></iframe></div></div>
  <div class="card" style="margin-top:16px"><div class="row between"><h2>Customer alerts sent</h2><span class="small mute">SMS: ${D.channels.sms ? '<span class="tag">connected</span>' : '<span class="tag t1">not connected yet</span>'} · Email: ${D.channels.email ? '<span class="tag">connected</span>' : '<span class="tag t1">not connected yet</span>'}</span></div><div id="alog" class="scroll" style="margin-top:10px"><p class="mute small">Loading…</p></div></div>`;
}
async function loadAlerts() {
  const EV = { join: 'Welcome', earn: 'Points earned', redeem: 'Reward redeemed', bonus: 'Birthday bonus' };
  try { const { log } = await api(A('/notifications')); const el = $('#alog'); if (!el) return;
    el.innerHTML = log.length ? `<table class="stack"><thead><tr><th>When</th><th>Alert</th><th>Channel</th><th>To</th><th>Status</th></tr></thead><tbody>${log.map(l => `<tr><td>${ago(l.at)}</td><td>${esc(EV[l.event] || l.event)}</td><td>${l.channel === 'sms' ? 'SMS' : 'Email'}</td><td>${esc(l.recipient)}</td><td><span class="tag ${l.status === 'failed' ? 'off' : l.status === 'logged' ? 't1' : ''}" title="${esc(l.info)}">${l.status === 'logged' ? 'test mode' : esc(l.status)}</span></td></tr>`).join('')}</tbody></table>` : '<p class="mute small">No alerts yet — they appear here as soon as a customer joins or earns points.</p>';
  } catch (e) {}
}
async function loadLog() {
  try { const { log } = await api(A('/reports/log')); const el = $('#rlog'); if (el) el.innerHTML = log.map(l => `<div><span>${esc(l.day)}</span><span class="tag ${l.ok ? '' : 'off'}">${l.ok ? 'Sent' : 'Failed'}</span></div>`).join('') || '<p class="mute small">No reports sent yet.</p>'; } catch (e) {}
}

function vProgram() {
  const d = st.draft, s = d.settings, owner = isOwner(), dis = owner ? '' : 'disabled';
  return `<div class="row between" style="margin-bottom:16px"><div><h1>Program</h1><p class="mute">How customers earn, what they unlock and how tiers work.</p></div>${owner ? '<button data-act="saveProg">Save changes</button>' : ''}</div>
  <div class="grid g2"><div class="card"><h2>Business</h2><label for="p_name">Name</label><input id="p_name" data-f="name" value="${esc(d.name)}" ${dis}><label for="p_cat">Category</label><select id="p_cat" data-f="category" ${dis}>${Object.entries(D.categories).map(([k, c]) => `<option value="${k}" ${d.category === k ? 'selected' : ''}>${c.icon} ${esc(c.label)}</option>`).join('')}</select><label for="p_area">Location</label><input id="p_area" data-f="area" value="${esc(d.area)}" ${dis}></div>
  <div class="card"><h2>Customer alerts</h2><p class="mute small">Instant messages to customers when they join, earn points, redeem a reward or get a birthday bonus. Each message has their personal link to all their rewards.</p><label class="switch"><input type="checkbox" data-b="alert_sms" ${d.alert_sms ? 'checked' : ''} ${dis}> SMS alerts</label><label class="switch" style="margin-top:8px"><input type="checkbox" data-b="alert_email" ${d.alert_email ? 'checked' : ''} ${dis}> Email alerts</label><p class="small mute">Customers can switch alerts off themselves from their rewards page.</p></div>
  <div class="card"><h2>Earning</h2><div class="grid g3" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:0 12px">
  <div><label for="p_rate">Points per ₹100</label><input id="p_rate" data-s="rate" type="number" min="1" value="${s.rate}" ${dis}></div>
  <div><label for="p_wel">Welcome bonus</label><input id="p_wel" data-s="welcome" type="number" min="0" value="${s.welcome}" ${dis}></div>
  <div><label for="p_bd">Birthday bonus</label><input id="p_bd" data-s="birthday" type="number" min="0" value="${s.birthday}" ${dis}></div></div>
  <p class="small mute">At ${s.rate} points per ₹100, a ₹2,000 purchase earns ${Math.floor(20 * s.rate)} points for a ${esc(s.tiers[0].name)} member.</p></div>
  <div class="card"><h2>Rewards</h2>${s.rewards.map((x, i) => `<div class="row" style="align-items:flex-end"><div style="flex:2 1 160px"><label for="rn${i}">Reward</label><input id="rn${i}" data-r="${i}" data-k="name" value="${esc(x.name)}" ${dis}></div><div style="flex:1 1 90px"><label for="rc${i}">Points</label><input id="rc${i}" data-r="${i}" data-k="cost" type="number" min="1" value="${x.cost}" ${dis}></div>${owner ? `<button class="ghost" data-act="rmReward" data-id="${i}" aria-label="Remove reward">✕</button>` : ''}</div>`).join('')}
  ${owner ? '<button class="ghost" style="margin-top:14px" data-act="addReward">+ Add reward</button>' : ''}</div>
  <div class="card"><h2>Tiers</h2>${s.tiers.map((t, i) => `<div class="row" style="align-items:flex-end"><div style="flex:1 1 110px"><label for="tn${i}">Tier</label><input id="tn${i}" data-t="${i}" data-k="name" value="${esc(t.name)}" ${dis}></div><div style="flex:1 1 110px"><label for="tm${i}">From spend ₹</label><input id="tm${i}" data-t="${i}" data-k="min" type="number" min="0" value="${t.min}" ${i === 0 ? 'disabled' : dis}></div><div style="flex:1 1 80px"><label for="tx${i}">Points ×</label><input id="tx${i}" data-t="${i}" data-k="mult" type="number" step="0.05" min="1" value="${t.mult}" ${dis}></div></div>`).join('')}
  <p class="small mute">Tiers unlock on a customer's lifetime spend. Higher tiers earn points faster.</p></div></div>`;
}

function vTeam() {
  const owner = isOwner(), L = st.staff;
  return `<h1>Team</h1><p class="mute">Give each staff member their own login. Staff can use the counter, members and QR codes; only the owner changes the program and reports.</p>
  <div class="grid g2" style="margin-top:16px"><div class="card"><h2>Logins</h2><div class="list" style="margin-top:8px">${L ? L.map(u => `<div><span><b>${esc(u.name || u.email)}</b><br><span class="small mute">${esc(u.email)} · ${esc(u.role)}</span></span>${owner && u.role === 'staff' ? `<button class="danger" data-act="rmStaff" data-id="${u.id}">Remove</button>` : ''}</div>`).join('') : '<p class="mute">Loading…</p>'}</div>
  ${owner ? `<h3 style="margin-top:20px">Add staff</h3><form id="sf"><div class="grid g2" style="gap:0 12px"><div><label for="s1">Name</label><input id="s1"></div><div><label for="s2">Email</label><input id="s2" type="email" required></div></div><label for="s3">Password (min 8 characters)</label><input id="s3" minlength="8" required><button style="margin-top:14px">Add staff login</button></form>` : ''}</div>
  <div class="card"><h2>Your links</h2><label>Dashboard login (this page)</label><div class="link"><span>${esc(D.base + '/b/' + D.restaurant.slug)}</span><button class="ghost" data-copy="${esc(D.base + '/b/' + D.restaurant.slug)}">Copy</button></div>
  <label>Customer page</label><div class="link"><span>${esc(guestUrl(''))}</span><button class="ghost" data-copy="${esc(guestUrl(''))}">Copy</button></div>
  <h3 style="margin-top:22px">Change your password</h3><form id="pf"><label for="pw1">Current password</label><input id="pw1" type="password" required autocomplete="current-password"><label for="pw2">New password</label><input id="pw2" type="password" minlength="8" required autocomplete="new-password"><button style="margin-top:14px">Update password</button></form></div></div>`;
}

/* ---------- render & routing ---------- */
let pending = false;
function busy() { const a = document.activeElement; return a && $('#main').contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName); }
function render(force) {
  if (!D) return; if (!force && busy()) { pending = true; return; } pending = false;
  const tabs = TABS.filter(t => !t[2] || isOwner() || t[0] === 'program');
  $('#nav').innerHTML = tabs.map(([k, l]) => `<a href="#${k}" class="${view === k ? 'on' : ''}">${l}</a>`).join('');
  if (view === 'program' && !st.draft) st.draft = JSON.parse(JSON.stringify({ name: D.restaurant.name, area: D.restaurant.area, category: D.restaurant.category, alert_email: !!D.restaurant.alert_email, alert_sms: !!D.restaurant.alert_sms, settings: S() }));
  $('#main').innerHTML = ({ dashboard: vDashboard, counter: vCounter, members: vMembers, campaigns: vCampaigns, qr: vQr, reports: vReports, program: vProgram, team: vTeam }[view] || vDashboard)();
  if (view === 'reports') { loadLog(); loadAlerts(); }
  if (view === 'team' && !st.staff) api(A('/staff')).then(r => { st.staff = r.staff; render(); }).catch(e => toast(e.message, true));
}
document.addEventListener('focusout', () => setTimeout(() => { if (pending && !busy()) render(); }, 50));
function route() {
  const h = location.hash.slice(1);
  view = TABS.some(t => t[0] === h) ? h : 'dashboard';
  if (view === 'reports' && !isOwner()) view = 'dashboard';
  st.confirm = null; if (view !== 'program') st.draft = null; render(true); window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

/* ---------- events ---------- */
document.addEventListener('click', async e => {
  const cp = e.target.closest('[data-copy]'); if (cp) { copyText(cp.dataset.copy, 'Link copied'); return; }
  const b = e.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act, id = b.dataset.id, ph = cleanPhone(st.phone);
  if (a === 'pick') { st.phone = id; st.bill = ''; st.confirm = null; if (b.dataset.go) location.hash = '#counter'; render(true); }
  else if (a === 'enroll') { const r = await act('/members', { phone: ph, name: $('#cname').value, email: $('#cemail').value, bday: $('#cbday').value }, r => r.member.name + ' joined · +' + S().welcome + ' points · alert sent'); if (r) { st.name = ''; st.bday = ''; st.email = ''; } }
  else if (a === 'earn') { const bill = $('#cbill').value; const r = await act('/earn', { phone: ph, bill }, r => '+' + r.pts + ' points' + (r.upgraded ? ' · upgraded to ' + r.upgraded + '!' : '') + ' · SMS & email sent'); if (r) { st.bill = ''; render(true); } }
  else if (a === 'bday') act('/bonus', { phone: ph }, '🎂 Birthday points added');
  else if (a === 'redeem') { if (st.confirm === id) { st.confirm = null; const rw = S().rewards.find(x => x.id === id); act('/redeem', { phone: ph, rewardId: id }, rw.name + ' redeemed'); } else { st.confirm = id; render(true); } }
  else if (a === 'csv') { const s = S(), L = mems().filter(SEG[st.seg][1]); copyText('name,phone,email,tier,points,visits,spend,joined,last_visit\n' + L.map(x => `"${x.name.replace(/"/g, '""')}",${x.phone},${x.email || ''},${tierOf(s, x.spend).name},${x.points},${x.visits},${x.spend},${new Date(x.joined).toLocaleDateString('en-IN')},${new Date(x.last).toLocaleDateString('en-IN')}`).join('\n'), L.length + ' members copied'); }
  else if (a === 'cseg') { st.cseg = id; st.tpl = PRESETS[id] || st.tpl; render(true); }
  else if (a === 'copyList') copyText(campaignList().txt, 'Messages copied');
  else if (a === 'copyCamp') copyText(campaignList().csv, 'Rows copied — paste into Google Sheets');
  else if (a === 'src') { st.src = id; render(true); }
  else if (a === 'print') window.print();
  else if (a === 'saveRep') { try { await api(A('/reports'), { method: 'PUT', body: { emails: $('#re').value, hour: +$('#rh').value, on: $('#ron').checked } }); await load(); toast('Report settings saved'); render(true); } catch (err) { toast(err.message, true); } }
  else if (a === 'testRep') { b.disabled = true; try { const r = await api(A('/reports/test'), { body: {} }); toast(r.preview ? 'Email server not set up yet — report saved on the server instead' : 'Test report sent to ' + r.to.join(', ')); loadLog(); } catch (err) { toast(err.message, true); } b.disabled = false; }
  else if (a === 'addReward') { st.draft.settings.rewards.push({ id: 'r' + Date.now().toString(36), name: 'New reward', cost: 300 }); render(true); }
  else if (a === 'rmReward') { if (st.draft.settings.rewards.length > 1) { st.draft.settings.rewards.splice(+id, 1); render(true); } else toast('Keep at least one reward', true); }
  else if (a === 'saveProg') { try { await api(A('/settings'), { method: 'PUT', body: st.draft }); st.draft = null; await load(); toast('Program saved'); render(true); } catch (err) { toast(err.message, true); } }
  else if (a === 'rmStaff') { try { await api(A('/staff/' + id), { method: 'DELETE' }); st.staff = null; toast('Staff login removed'); render(true); } catch (err) { toast(err.message, true); } }
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'sf') { try { await api(A('/staff'), { body: { name: $('#s1').value, email: $('#s2').value, password: $('#s3').value } }); st.staff = null; toast('Staff login created'); render(true); } catch (err) { toast(err.message, true); } }
  if (e.target.id === 'pf') { try { await api('/api/me/password', { body: { current: $('#pw1').value, next: $('#pw2').value } }); e.target.reset(); toast('Password updated'); } catch (err) { toast(err.message, true); } }
});
document.addEventListener('input', e => {
  const t = e.target, s = D && S();
  if (t.id === 'cphone') { const was = cleanPhone(st.phone).length === 10; st.phone = t.value; const now = cleanPhone(t.value).length === 10; if (was || now) { st.confirm = null; render(true); const i = $('#cphone'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
  else if (t.id === 'cbill') { st.bill = t.value; const m = byPhone(cleanPhone(st.phone)); if (m) $('#prev').textContent = Math.floor((+t.value || 0) / 100 * s.rate * tierOf(s, m.spend).mult); }
  else if (t.id === 'cname') st.name = t.value; else if (t.id === 'cemail') st.email = t.value; else if (t.id === 'cbday') st.bday = t.value;
  else if (t.id === 'mq') { st.q = t.value; $('#mrows').innerHTML = memberRows(); }
  else if (t.id === 'mseg') { st.seg = t.value; $('#mrows').innerHTML = memberRows(); }
  else if (t.id === 'ctpl') { st.tpl = t.value; $('#cout').textContent = campaignList().txt || 'No guests in this group yet.'; }
  else if (t.dataset.f) st.draft[t.dataset.f] = t.value;
  else if (t.dataset.b) st.draft[t.dataset.b] = t.checked;
  else if (t.dataset.s) st.draft.settings[t.dataset.s] = +t.value;
  else if (t.dataset.r) st.draft.settings.rewards[+t.dataset.r][t.dataset.k] = t.dataset.k === 'cost' ? +t.value : t.value;
  else if (t.dataset.t) st.draft.settings.tiers[+t.dataset.t][t.dataset.k] = t.dataset.k === 'name' ? t.value : +t.value;
});
document.addEventListener('keydown', e => { if (e.key !== 'Enter') return; const id = e.target.id; if (id === 'cbill') $('[data-act=earn]')?.click(); else if (id === 'cname') $('[data-act=enroll]')?.click(); });
$('#out').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.href = '/b/' + encodeURIComponent(slug); };
boot();
}
