# Mapzy Rewards — restaurant loyalty SaaS

By ENM Technologies Pvt. Ltd. · info@mapzy.ai

A multi-restaurant loyalty platform. Mapzy sells it to restaurants; each restaurant gets its own login link, guest page and QR codes, and a daily email report.

## What's inside

| Link | Who uses it | What it does |
|---|---|---|
| `/` | Everyone | Mapzy Rewards landing page + login |
| `/admin` | Mapzy team | Add restaurants (creates owner login + links), set plan, pause/activate, see members and revenue across all restaurants |
| `/r/<restaurant>` | Restaurant owner & staff | Their own dashboard: Dashboard, Counter, Members, Campaigns, **QR codes**, **Reports**, Program, Team |
| `/g/<restaurant>` | Guests (public, no login) | Opens from the QR code: join in 10 seconds, see points, rewards unlocked and history |
| `/qr/<restaurant>.png` / `.svg` | Printing | QR code images. `?src=table` tags where the QR was placed |

**Roles:** `admin` (Mapzy, sees every restaurant) · `owner` (one restaurant, changes program/reports/team) · `staff` (counter, members, QR, campaigns). Each restaurant can only see its own data.

**Daily reports:** each owner sets the emails (Gmail or any inbox) and the time. The server checks every hour and sends each restaurant's report once a day. Owners can send a test report any time.

## Run it locally (5 minutes)

Needs Node.js 18 or newer.

```bash
npm install
cp .env.example .env        # then edit the values
npm run seed-demo           # optional: sample restaurant for sales demos
npm start
```

Open http://localhost:3000 and log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`.
Demo restaurant: http://localhost:3000/r/spice-route-demo — `demo@mapzy.ai` / `Demo@12345`.

The `.env` file is not loaded automatically: either export the variables in your shell, run `node --env-file=.env server.js` (Node 20.6+), or set them in your hosting dashboard.

## Settings (environment variables)

| Name | Example | Notes |
|---|---|---|
| `BASE_URL` | `https://rewards.mapzy.ai` | Public address. Used inside QR codes and email links — **set this before printing QR codes** |
| `JWT_SECRET` | long random text | Keeps logins valid across restarts. Generate: `openssl rand -hex 32` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | | First Mapzy admin, created on the very first start only |
| `PORT` | `3000` | |
| `TZ` | `Asia/Kolkata` | Time zone for "today" and report times |
| `DATA_DIR` | `/data` | Where the SQLite database lives. Must be a persistent disk |
| `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `MAIL_FROM` | see below | Email for daily reports. If empty, reports are saved to `DATA_DIR/outbox/` instead of sent |

### Email (daily reports)

- **Mapzy Titan mailbox (recommended, e.g. reports@mapzy.ai):** `SMTP_HOST=smtp.titan.email`, `SMTP_PORT=465`, `SMTP_USER=reports@mapzy.ai`, `SMTP_PASS=<mailbox password>`, `MAIL_FROM="Mapzy Rewards <reports@mapzy.ai>"`
- **Gmail / Google Workspace:** turn on 2-step verification, create an App Password (Google Account → Security → App passwords), then `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=you@gmail.com`, `SMTP_PASS=<16-letter app password>`.

Owners receive reports in **any** inbox they type in the Reports tab (Gmail included) — they don't need to connect anything.

## Deploy

Any host that runs Node.js with a persistent disk works: a VPS (DigitalOcean, AWS Lightsail, Hostinger VPS), Render, Railway or Fly.io.

**With Docker:**
```bash
docker build -t mapzy-rewards .
docker run -d -p 3000:3000 -v mapzy-data:/data --env-file .env --restart unless-stopped mapzy-rewards
```

**On a VPS without Docker:** install Node 20, copy this folder, `npm install --omit=dev`, then keep it running with `pm2 start server.js --name mapzy-rewards` and put Nginx/Caddy in front for HTTPS on `rewards.mapzy.ai`.

**Backups:** copy `DATA_DIR/mapzy-rewards.db` daily (e.g. a cron job to S3/Google Drive). It holds every restaurant's data.

## Onboarding a restaurant (sales flow)

1. `/admin` → **+ Add restaurant** → name, location, owner email + password, plan.
2. Copy the two links shown: owner dashboard and guest page. Send the dashboard link and password to the owner.
3. Owner opens **QR codes** → picks "Table" → **Print table card** or downloads PNG/SVG for their printer.
4. Owner sets **Program** (points per ₹100, rewards, tiers) and **Reports** (emails + time), and adds staff in **Team**.

## Recommended next steps before scaling

- **OTP on guest sign-in** (MSG91 / Twilio / WhatsApp OTP) — today anyone who types a member's number can see their first name and points.
- **WhatsApp Business API** (e.g. Gupshup, Interakt, AiSensy) to send campaigns directly instead of copying them to a sheet.
- **Billing** — collect the monthly fee with Cashfree subscriptions and pause restaurants automatically when unpaid.
- **Password reset by email** for owners and staff.
- **POS integration** (Petpooja, Posist) so points are added automatically from the bill.
- Move from SQLite to PostgreSQL when you pass ~500 restaurants or need several servers.

## Files

```
server.js      API, logins, QR images, guest API, hourly report job
db.js          SQLite tables and default program
report.js      Daily email report (HTML) and sending
seed-demo.js   Sample restaurant for demos
public/        Pages: index (login), admin, app (restaurant dashboard), guest
```
