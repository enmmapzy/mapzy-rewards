// Adds a sample restaurant with guests and visits, for sales demos.
// Usage: npm run seed-demo    → login demo@mapzy.ai / Demo@12345 at /r/spice-route-demo
const bcrypt = require('bcryptjs');
const { db, DEFAULT_SETTINGS } = require('./db');

const slug = 'spice-route-demo';
if (db.prepare('SELECT 1 FROM restaurants WHERE slug=?').get(slug)) { console.log('Demo restaurant already exists: /r/' + slug); process.exit(0); }
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const s = DEFAULT_SETTINGS(), DAY = 864e5, now = Date.now();
const tierOf = spend => { let t = s.tiers[0]; for (const x of s.tiers) if (spend >= x.min) t = x; return t; };

db.transaction(() => {
  const rid = db.prepare(`INSERT INTO restaurants (slug,name,area,settings,report_emails,plan,created) VALUES (?,?,?,?,?,?,?)`)
    .run(slug, 'Spice Route Kitchen (Demo)', 'Sector 29, Gurugram', JSON.stringify(s), 'demo@mapzy.ai', 'pro', now - 90 * DAY).lastInsertRowid;
  db.prepare(`INSERT INTO users (rid,email,name,pass,role,created) VALUES (?,?,?,?,?,?)`).run(rid, 'demo@mapzy.ai', 'Demo Owner', bcrypt.hashSync('Demo@12345', 10), 'owner', now);
  const names = ['Aarav Mehta', 'Priya Sharma', 'Rohan Gupta', 'Ananya Singh', 'Vikram Malhotra', 'Ishita Kapoor', 'Karan Verma', 'Neha Arora', 'Siddharth Jain', 'Tanvi Bansal', 'Arjun Nair', 'Meera Iyer', 'Kabir Khanna', 'Riya Chopra', 'Aditya Rao', 'Sneha Patel', 'Rahul Bhatia', 'Pooja Saxena', 'Nikhil Ahuja', 'Kavya Reddy', 'Manav Sethi', 'Diya Agarwal', 'Yash Thakur', 'Simran Gill', 'Dev Malik', 'Aisha Khan', 'Kunal Batra', 'Sara Dsouza'];
  const srcs = ['qr:table', 'qr:table', 'qr:counter', 'qr:instagram', 'counter', 'counter'];
  const insM = db.prepare(`INSERT INTO members (rid,phone,name,bday,points,spend,visits,source,joined,last) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const insT = db.prepare(`INSERT INTO txns (rid,mid,type,pts,amount,note,at) VALUES (?,?,?,?,?,?,?)`);
  names.forEach((name, i) => {
    const joinD = 3 + Math.floor(rnd() * 85), visits = 1 + Math.floor(rnd() * rnd() * 12);
    const month = i < 3 ? new Date().getMonth() + 1 : 1 + Math.floor(rnd() * 12);
    const bday = `199${Math.floor(rnd() * 9)}-${String(month).padStart(2, '0')}-${String(1 + Math.floor(rnd() * 27)).padStart(2, '0')}`;
    const joined = now - joinD * DAY;
    const mid = insM.run(rid, String(9810000000 + Math.floor(rnd() * 89999999)), name, bday, 0, 0, 0, srcs[i % srcs.length], joined, joined).lastInsertRowid;
    let points = s.welcome, spend = 0, last = joined;
    insT.run(rid, mid, 'join', s.welcome, 0, 'Welcome bonus', joined);
    const days = Array.from({ length: visits }, () => Math.floor(rnd() * joinD)).sort((a, b) => b - a);
    days.forEach((d, j) => {
      const bill = Math.round((600 + rnd() * 3400) / 10) * 10, t = tierOf(spend), p = Math.floor(bill / 100 * s.rate * t.mult);
      last = now - d * DAY - j * 3600e3; points += p; spend += bill;
      insT.run(rid, mid, 'earn', p, bill, `${t.name} ×${t.mult}`, last);
      if (points >= 400 && rnd() < 0.35) { points -= 400; insT.run(rid, mid, 'redeem', -400, 0, 'Free main course', last + 600e3); }
    });
    db.prepare('UPDATE members SET points=?, spend=?, visits=?, last=? WHERE id=?').run(points, spend, visits, last, mid);
  });
})();
console.log('Demo restaurant created → /r/' + slug + '  (login demo@mapzy.ai / Demo@12345)');
