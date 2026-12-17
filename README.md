# Mapzy Rewards — loyalty SaaS for every local business

By ENM Technologies Pvt. Ltd. · info@mapzy.ai

A multi-business loyalty platform: restaurants, cafés, salons, spas, gyms, jewellers, fashion & retail, grocery, pharmacies, hotels, services and more. Mapzy sells it to businesses; each one gets its own login link, customer page and QR codes, and a daily email report.

**Customers** join with their mobile number and email, get an **instant SMS + email** when they join, earn points, redeem a reward or get a birthday bonus, and have **one personal link (`/c/<token>`) and one wallet (`/me`)** showing their points at every Mapzy Rewards business they visit.

## What's inside

| Link | Who uses it | What it does |
|---|---|---|
| `/` | Everyone | Mapzy Rewards landing page + login |
| `/admin` | Mapzy team | Add businesses with a category (creates owner login, starter rewards for that category and links), set plan, pause/activate |
| `/b/<business>` | Owner & staff | Their dashboard: Dashboard, Counter, Customers, Campaigns, **QR codes**, **Reports & alerts**, Program, Team (`/r/…` still works) |
| `/g/<business>` | Customers (public) | Opens from the QR code: join with phone + email, see points here. Returning customers confirm with an OTP |
| `/me` | Customers | **Unified wallet** — total points and every business they've joined. Sign in with phone or email + OTP |
| `/c/<token>` | Customers | Personal link sent in every SMS/email — opens their wallet on any device |
| `/demo` | Sales team | Clickable walkthrough of the whole platform on sample data — share it with prospects |
| `/qr/<business>.png` / `.svg` | Printing | QR code images. `?src=table` tags where the QR was placed |

**One customer, every business:** customers are stored once (by mobile number). When a customer joins a second business, the counter shows they're already a Mapzy Rewards customer and pre-fills their name; the wallet adds up points from every business. Each business keeps its own points balance and rewards (a salon's points buy salon rewards), and the wallet shows the total and the rewards ready at each one.

**Roles:** `admin` (Mapzy, sees every restaurant) · `owner` (one restaurant, changes program/reports/team) · `staff` (counter, members, QR, campaigns). Each restaurant can only see its own data.

**Daily reports:** each owner sets the emails (Gmail or any inbox) and the time. The server checks every hour and sends each restaurant's report once a day. Owners can send a test report any time.

## Deploy on Vercel (recommended)

The whole app runs as one Vercel Function; pages and images are served from `public/` by Vercel's CDN (see `vercel.json`).

1. **Import the repo:** go to [vercel.com/new](https://vercel.com/new) → import `enmmapzy/mapzy-rewards`. Framework preset: *Express* (detected automatically). No build command needed.
2. **Add a database (Turso, free tier):** in the Vercel project → **Storage** → **Create / Connect Database** → **Turso** (Marketplace). This adds `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` automatically. Tables are created on the first request.
   *Alternatively* create a database at turso.tech and paste those two values under **Settings → Environment Variables**.
3. **Add environment variables** (Settings → Environment Variables):

   | Name | Value |
   |---|---|
   | `JWT_SECRET` | long random text (`openssl rand -hex 32`) — **required** |
   | `ADMIN_EMAIL` / `ADMIN_PASSWORD` | your Mapzy admin login (created on first start) |
   | `BASE_URL` | `https://rewards.mapzy.ai` once your domain is connected (optional before that) |
   | `CRON_SECRET` | any random text — protects the daily-report job |
   | `NODE_ENV` | `production` |
   | `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `MAIL_FROM` | your Titan / Gmail mailbox (see Email below) |
   | `SMS_PROVIDER` + provider keys | when your DLT registration is done (see SMS below) |

4. **Deploy.** Then open `https://<your-project>.vercel.app/admin` and log in.
5. **Custom domain:** Project → Settings → **Domains** → add `rewards.mapzy.ai` and create the CNAME record Vercel shows. Then set `BASE_URL` to it and redeploy — **before printing QR codes**, because QR codes contain this address.
6. **Demo data (optional):** on your laptop, run `TURSO_DATABASE_URL=… TURSO_AUTH_TOKEN=… npm run seed-demo` with the same two values.

**Daily reports on Vercel:** `vercel.json` schedules `/api/cron/reports?all=1` once a day at 16:30 UTC (**10 PM IST**), which works on the free Hobby plan — every business gets its report then. On **Vercel Pro** you can let each business pick its own hour: change the schedule to `"0 * * * *"`, the path to `/api/cron/reports`, and add the variable `REPORTS_HOURLY=1`.

**Good to know on Vercel:** alerts are finished in the background after each response (`waitUntil`), files can't be saved to disk (test-mode emails go to `/tmp`, so connect SMTP), and the login rate-limit is per server instance.

## Run it locally

Needs Node.js 18 or newer.

```bash
npm install
cp .env.example .env        # then edit the values
npm run seed-demo           # optional: sample restaurant for sales demos
npm start
```

Open http://localhost:3000 and log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`.
Demo businesses: `/b/spice-route-demo` (restaurant), `/b/glow-salon-demo` (salon), `/b/iron-house-demo` (gym) — `demo@mapzy.ai`, `salon@mapzy.ai`, `gym@mapzy.ai`, all with password `Demo@12345`. Customer wallet: `/me` → `9810012345` (in test mode the code is shown on screen).

The `.env` file is not loaded automatically: either export the variables in your shell, run `node --env-file=.env server.js` (Node 20.6+), or set them in your hosting dashboard.

## Settings (environment variables)

| Name | Example | Notes |
|---|---|---|
| `BASE_URL` | `https://rewards.mapzy.ai` | Public address. Used inside QR codes and email links — **set this before printing QR codes** |
| `JWT_SECRET` | long random text | Keeps logins valid across restarts. Generate: `openssl rand -hex 32` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | | First Mapzy admin, created on the very first start only |
| `PORT` | `3000` | |
| `TZ` | `Asia/Kolkata` | Time zone for "today" and report times |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | from Turso | Hosted database (required on Vercel). If empty off Vercel, a local file in `DATA_DIR` is used |
| `DATA_DIR` | `/data` | Local database folder when not using Turso. Must be a persistent disk |
| `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `MAIL_FROM` | see below | Email for customer alerts, OTP codes and daily reports. If empty, emails are saved to `DATA_DIR/outbox/` |
| `SMS_PROVIDER` | `msg91` / `fast2sms` / `twilio` | SMS for customer alerts and OTP codes. If empty, SMS go to `DATA_DIR/outbox/sms.log` and the OTP is shown on screen (**test mode — never leave empty in production**) |

### Email (daily reports)

- **Mapzy Titan mailbox (recommended, e.g. reports@mapzy.ai):** `SMTP_HOST=smtp.titan.email`, `SMTP_PORT=465`, `SMTP_USER=reports@mapzy.ai`, `SMTP_PASS=<mailbox password>`, `MAIL_FROM="Mapzy Rewards <reports@mapzy.ai>"`
- **Gmail / Google Workspace:** turn on 2-step verification, create an App Password (Google Account → Security → App passwords), then `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=you@gmail.com`, `SMTP_PASS=<16-letter app password>`.

Owners receive reports in **any** inbox they type in the Reports tab (Gmail included) — they don't need to connect anything.

### SMS (customer alerts + OTP)

Indian SMS must use DLT-registered sender IDs and templates (TRAI rules). Steps:
1. Register Mapzy/ENM Technologies on a DLT portal (Jio, Vodafone-Idea, Airtel…) with a sender ID such as `MAPZYR`, and register one template per message (texts below).
2. **MSG91 (recommended):** create a "Flow" for each template, then set `SMS_PROVIDER=msg91`, `MSG91_AUTHKEY`, and `MSG91_TEMPLATE_OTP`, `MSG91_TEMPLATE_JOIN`, `MSG91_TEMPLATE_EARN`, `MSG91_TEMPLATE_REDEEM`, `MSG91_TEMPLATE_BONUS`. Variables sent: `name`, `business`, `points`, `balance`, `amount`, `reward`, `link`, `otp`.
3. **Fast2SMS** (quick start, non-DLT "Quick SMS" route, higher cost per SMS): `SMS_PROVIDER=fast2sms`, `FAST2SMS_KEY`.
4. **Twilio:** `SMS_PROVIDER=twilio`, `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM`.

Template texts to register (variables in `{#var#}` form for DLT):
- OTP: `{#var#} is your Mapzy Rewards code. Valid for 10 minutes. Do not share it. -Mapzy`
- Join: `Welcome to {#var#} rewards, {#var#}! {#var#} pts added. Balance {#var#} pts. All your rewards: {#var#} -Mapzy`
- Earn: `+{#var#} pts at {#var#} on Rs {#var#}. Balance {#var#} pts. {#var#} -Mapzy`
- Redeem: `Enjoy your {#var#} at {#var#}! {#var#} pts used, balance {#var#} pts. {#var#} -Mapzy`
- Bonus: `Happy birthday {#var#}! {#var#} added {#var#} bonus pts. Balance {#var#} pts. {#var#} -Mapzy`

Every alert is logged; owners see them under **Reports & alerts**. Customers can switch SMS or email alerts off from their wallet, and owners can switch either channel off for their business in **Program**.

## Deploy on a normal server (instead of Vercel)

Any host that runs Node.js with a persistent disk works (it uses a local database file unless `TURSO_DATABASE_URL` is set): a VPS (DigitalOcean, AWS Lightsail, Hostinger VPS), Render, Railway or Fly.io.

**With Docker:**
```bash
docker build -t mapzy-rewards .
docker run -d -p 3000:3000 -v mapzy-data:/data --env-file .env --restart unless-stopped mapzy-rewards
```

**On a VPS without Docker:** install Node 20, copy this folder, `npm install --omit=dev`, then keep it running with `pm2 start server.js --name mapzy-rewards` and put Nginx/Caddy in front for HTTPS on `rewards.mapzy.ai`.

**Backups:** on Turso, backups and point-in-time restore are built in. On your own server, copy `DATA_DIR/mapzy-rewards.db` daily.

## Onboarding a business (sales flow)

1. `/admin` → **+ Add business** → name, **category**, location, owner email + password, plan.
2. Copy the two links shown: owner dashboard and guest page. Send the dashboard link and password to the owner.
3. Owner opens **QR codes** → picks where it goes (table, counter, shop window…) → **Print card** or downloads PNG/SVG.
4. Owner sets **Program** (points per ₹100, rewards, tiers) and **Reports** (emails + time), and adds staff in **Team**.

## Recommended next steps before scaling

- **WhatsApp Business API** (e.g. Gupshup, Interakt, AiSensy) to send campaigns directly instead of copying them to a sheet.
- **Billing** — collect the monthly fee with Cashfree subscriptions and pause restaurants automatically when unpaid.
- **Password reset by email** for owners and staff.
- **POS integration** (Petpooja, Posist) so points are added automatically from the bill.

## Files

```
server.js      API, logins, customers + OTP, QR images, hourly report job
notify.js      Instant customer alerts (email + SMS) and OTP delivery
db.js          Database (Turso/libSQL), tables, migrations, business categories
vercel.json    Vercel page routes + daily report cron
report.js      Daily email report (HTML) and sending
seed-demo.js   Sample restaurant for demos
public/        Pages: index (login), admin, app (business dashboard), guest (QR page), me (customer wallet)
```
