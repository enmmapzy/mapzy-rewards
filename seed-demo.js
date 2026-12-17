// Adds sample businesses (restaurant, salon, gym) that share customers — for sales demos.
// Usage: npm run seed-demo
//   Owners: demo@mapzy.ai / Demo@12345 (Spice Route), salon@mapzy.ai / Demo@12345, gym@mapzy.ai / Demo@12345
//   Customer wallet: /me → sign in with 9810012345 (test-mode code is shown on screen)
const bcrypt = require('bcryptjs');
// Works against your Turso database too: TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... npm run seed-demo
const { db, DEFAULT_SETTINGS, newToken } = require('./db');

(async () => {
await db.ready;
if (await db.get("SELECT 1 FROM restaurants WHERE slug='spice-route-demo'")) { console.log('Demo data already exists.'); process.exit(0); }
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const DAY = 864e5, now = Date.now(), pass = bcrypt.hashSync('Demo@12345', 10);
const tierOf = (s, spend) => { let t = s.tiers[0]; for (const x of s.tiers) if (spend >= x.min) t = x; return t; };

const BIZ = [
  { slug: 'spice-route-demo', name: 'Spice Route Kitchen', area: 'Sector 29, Gurugram', category: 'restaurant', owner: 'demo@mapzy.ai', n: 28, bill: [600, 3400] },
  { slug: 'glow-salon-demo', name: 'Glow Unisex Salon', area: 'Golf Course Road, Gurugram', category: 'salon', owner: 'salon@mapzy.ai', n: 18, bill: [500, 4500] },
  { slug: 'iron-house-demo', name: 'Iron House Fitness', area: 'DLF Phase 4, Gurugram', category: 'gym', owner: 'gym@mapzy.ai', n: 14, bill: [1500, 6000] }
];
const people = ['Aarav Mehta', 'Priya Sharma', 'Rohan Gupta', 'Ananya Singh', 'Vikram Malhotra', 'Ishita Kapoor', 'Karan Verma', 'Neha Arora', 'Siddharth Jain', 'Tanvi Bansal', 'Arjun Nair', 'Meera Iyer', 'Kabir Khanna', 'Riya Chopra', 'Aditya Rao', 'Sneha Patel', 'Rahul Bhatia', 'Pooja Saxena', 'Nikhil Ahuja', 'Kavya Reddy', 'Manav Sethi', 'Diya Agarwal', 'Yash Thakur', 'Simran Gill', 'Dev Malik', 'Aisha Khan', 'Kunal Batra', 'Sara Dsouza'];

await db.tx(async db => {
  // shared customers — the first one has a fixed number so you can sign in to the wallet
  const cust = [];
  for (const [i, name] of people.entries()) {
    const phone = i === 0 ? '9810012345' : String(9810000000 + Math.floor(rnd() * 89999999));
    const email = name.toLowerCase().replace(/[^a-z]+/g, '.') + '@example.com';
    const id = (await db.run('INSERT INTO customers (phone,email,name,token,created) VALUES (?,?,?,?,?)', phone, email, name, newToken(), now - 120 * DAY)).lastInsertRowid;
    const month = i < 3 ? new Date().getMonth() + 1 : 1 + Math.floor(rnd() * 12);
    cust.push({ id, phone, email, name, bday: `199${Math.floor(rnd() * 9)}-${String(month).padStart(2, '0')}-${String(1 + Math.floor(rnd() * 27)).padStart(2, '0')}` });
  }
  const srcs = ['qr:table', 'qr:table', 'qr:counter', 'qr:instagram', 'counter', 'counter'];
  for (const b of BIZ) {
    const s = DEFAULT_SETTINGS(b.category);
    const rid = (await db.run(`INSERT INTO restaurants (slug,name,area,category,settings,report_emails,plan,created) VALUES (?,?,?,?,?,?,?,?)`,
      b.slug, b.name, b.area, b.category, JSON.stringify(s), b.owner, 'pro', now - 100 * DAY)).lastInsertRowid;
    await db.run(`INSERT OR IGNORE INTO users (rid,email,name,pass,role,created) VALUES (?,?,?,?,?,?)`, rid, b.owner, 'Demo Owner', pass, 'owner', now);
    const insT = (...v) => db.run(`INSERT INTO txns (rid,mid,type,pts,amount,note,at) VALUES (?,?,?,?,?,?,?)`, ...v);
    for (const [i, c] of cust.slice(0, b.n).entries()) {
      const joinD = 3 + Math.floor(rnd() * 85), visits = 1 + Math.floor(rnd() * rnd() * (b.category === 'gym' ? 6 : 12)), joined = now - joinD * DAY;
      const mid = (await db.run(`INSERT INTO members (rid,cid,phone,email,name,bday,points,source,joined,last) VALUES (?,?,?,?,?,?,?,?,?,?)`, rid, c.id, c.phone, c.email, c.name, c.bday, 0, srcs[i % srcs.length], joined, joined)).lastInsertRowid;
      let points = s.welcome, spend = 0, last = joined;
      await insT(rid, mid, 'join', s.welcome, 0, 'Welcome bonus', joined);
      for (const [j, d] of Array.from({ length: visits }, () => Math.floor(rnd() * joinD)).sort((a, z) => z - a).entries()) {
        const bill = Math.round((b.bill[0] + rnd() * (b.bill[1] - b.bill[0])) / 10) * 10, t = tierOf(s, spend), p = Math.floor(bill / 100 * s.rate * t.mult);
        last = now - d * DAY - j * 3600e3; points += p; spend += bill;
        await insT(rid, mid, 'earn', p, bill, `${t.name} ×${t.mult}`, last);
        const rw = s.rewards[1];
        if (points >= rw.cost && rnd() < 0.35) { points -= rw.cost; await insT(rid, mid, 'redeem', -rw.cost, 0, rw.name, last + 600e3); }
      }
      await db.run('UPDATE members SET points=?, spend=?, visits=?, last=? WHERE id=?', points, spend, visits, last, mid);
    }
  }
});
console.log('Demo businesses created: /b/spice-route-demo, /b/glow-salon-demo, /b/iron-house-demo (password Demo@12345)');
console.log('Customer wallet demo: /me → 9810012345');
})().catch(e => { console.error(e); process.exit(1); });
