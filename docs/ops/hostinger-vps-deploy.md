# Deploying LeadAtlas on a Hostinger VPS (no Docker)

This runbook covers one Ubuntu VPS running everything: PostgreSQL, Redis, the
API, the worker and the web app, behind nginx with HTTPS. Email goes out
through a Hostinger business mailbox over SMTP.

Do the steps in order. Commands run as a sudo user unless noted. Replace
`app.example.com` with your domain.

## 0. Before you start

- A domain whose DNS you control (A record → VPS IP).
- A Hostinger business mailbox on that domain, e.g. `sales@example.com`.
- SSH access to the VPS.

## 1. System packages

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git nginx postgresql redis-server certbot python3-certbot-nginx
# Node.js: install the version in .nvmrc (currently 24.x) with nvm or NodeSource.
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
# open a new shell, then:
nvm install 24 && node -v && npm -v
```

Firewall: only SSH and web are public. PostgreSQL (5432), Redis (6379),
the API (4000) and Next.js (3000) stay on localhost.

```bash
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
```

## 2. PostgreSQL and Redis

```bash
sudo -u postgres psql -c "CREATE USER leadmate WITH PASSWORD '<strong-password>';"
sudo -u postgres psql -c "CREATE DATABASE leadmate OWNER leadmate;"
```

Redis: in `/etc/redis/redis.conf` keep `bind 127.0.0.1 ::1`, set
`supervised systemd`, and (recommended) `requirepass <redis-password>`.
Then `sudo systemctl restart redis-server`.

## 3. Get the code and install

```bash
sudo useradd -m -s /bin/bash leadmate
sudo -iu leadmate
git clone <your-repo-url> app && cd app
npm ci
```

## 4. Configure `.env`

Copy `.env.example` to `.env` (`chmod 600 .env`) and set at least:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `API_HOST` | `127.0.0.1` (API not reachable from outside) |
| `TRUST_PROXY` | `loopback` (one nginx on the same host) |
| `APP_BASE_URL` | `https://app.example.com` |
| `API_BASE_URL`, `PUBLIC_API_URL` | `https://app.example.com` |
| `NEXT_PUBLIC_API_URL` | `https://app.example.com/api/v1`. Next.js does not read the root `.env`: pass it to the build (section 6). |
| `DATABASE_URL` | `postgresql://leadmate:<pw>@localhost:5432/leadmate` |
| `REDIS_URL` | `redis://:<redis-password>@localhost:6379/0` |
| `SESSION_SECRET` | 48+ random characters |
| `CREDENTIAL_ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `UNSUBSCRIBE_TOKEN_SECRET` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `SEED_SUPER_ADMIN_EMAIL` / `_PASSWORD` | your first admin login |
| `OUTREACH_WHATSAPP_PROVIDER` | `mock` until Meta is set up |
| `OUTREACH_EMAIL_PROVIDER` | `smtp` (see section 8) |

Production refuses to boot when a required value is missing or a key is
invalid; the error names the variable. **Back up `CREDENTIAL_ENCRYPTION_KEY`
somewhere safe**: without it stored data-source credentials cannot be read.

## 5. Database schema and first admin

```bash
npm run db:migrate:deploy      # applies prisma/migrations, never resets data
npm run db:migrate:status      # must say "Database schema is up to date"
npm run db:generate -w packages/db
npm run db:seed                # only on the first deploy
```

## 6. Build the web app

```bash
NEXT_PUBLIC_API_URL=https://app.example.com/api/v1 npm run build -w apps/web
```

The API and worker run from TypeScript through `tsx`; they need no build.

## 7. Run with systemd

Create three units (as root). Example for the API, `/etc/systemd/system/leadmate-api.service`:

```ini
[Unit]
Description=LeadAtlas API
After=network.target postgresql.service redis-server.service

[Service]
User=leadmate
WorkingDirectory=/home/leadmate/app/apps/api
ExecStart=/home/leadmate/.nvm/versions/node/v24.19.0/bin/node ../../node_modules/tsx/dist/cli.mjs src/server.ts
EnvironmentFile=/home/leadmate/app/.env
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

- `leadmate-worker.service`: same, `WorkingDirectory=.../apps/worker`, `ExecStart=... src/index.ts`.
- `leadmate-web.service`: `WorkingDirectory=.../apps/web`, `ExecStart=<node> ../../node_modules/next/dist/bin/next start -p 3000 -H 127.0.0.1`.

Adjust the node path to `which node` for the leadmate user. Then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now leadmate-api leadmate-worker leadmate-web
journalctl -u leadmate-api -f        # check for "listening" and no config errors
```

## 8. nginx and HTTPS

`/etc/nginx/sites-available/leadmate`:

```nginx
server {
    server_name app.example.com;
    client_max_body_size 3m;   # CSV import is up to 1 MB of JSON

    location /api/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
    location /health { proxy_pass http://127.0.0.1:4000; }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/leadmate /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d app.example.com
curl -s https://app.example.com/health
```

## 9. Email (Hostinger mailbox over SMTP)

### 9.1 DNS records (in Hostinger DNS or wherever the domain's DNS is)

Without these, mail lands in spam or is rejected. hPanel → Emails → your
domain shows the exact values to copy:

- **MX**: Hostinger's mail servers (set up when the mailbox is created).
- **SPF** (TXT on `@`): the value hPanel gives, e.g. `v=spf1 include:_spf.mail.hostinger.com ~all`. Only **one** SPF record per domain.
- **DKIM** (TXT/CNAME): enable in hPanel and add the record it shows.
- **DMARC** (TXT on `_dmarc`): start with `v=DMARC1; p=none; rua=mailto:dmarc@example.com`, move to `p=quarantine` once reports look clean.

Check with an external tester (e.g. send a test to mail-tester.com) before real outreach.

### 9.2 `.env`

```
OUTREACH_EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.hostinger.com     # confirm in hPanel → Emails → Configuration
SMTP_PORT=465
SMTP_USER=sales@example.com
SMTP_PASS=<mailbox password>
SMTP_FROM_EMAIL=sales@example.com
SMTP_FROM_NAME=Your Company
SMTP_REPLY_TO=sales@example.com
SMTP_DAILY_LIMIT=50               # raise slowly (warm-up), stay under the plan limit
EMAIL_FOOTER_TEXT=Your Company Ltd, street, city, country
PUBLIC_API_URL=https://app.example.com
UNSUBSCRIBE_TOKEN_SECRET=<same value for API and worker>
IMAP_HOST=imap.hostinger.com      # bounce reading, read-only
IMAP_PORT=993
```

Restart API and worker after changing `.env`.

### 9.3 How sending works

- Each email is one approved draft sent by the worker. Nothing is sent automatically.
- Every email has the sender footer, an unsubscribe link, and `List-Unsubscribe` one-click headers.
  Clicking unsubscribe adds the address to the suppression list immediately.
- The worker counts sends per mailbox per day (`SMTP_DAILY_LIMIT`); over the limit, sends wait and retry.
- "SENT" means Hostinger's server accepted the email. Hard bounces are read from the
  mailbox every 10 minutes (read-only) and mark the delivery FAILED and the address suppressed.
- SMTP gives no "delivered" or "opened" signal; a delivery stays SENT unless it bounces.

## 10. Backups

Follow [production-backup-dr.md](production-backup-dr.md) (daily `pg_dump`, 30-day
retention, a copy off the VPS, a tested restore). Also keep a copy of `.env`
(it contains the encryption key) outside the VPS.

## 11. Updating to a new version

```bash
sudo -iu leadmate && cd app
git pull
npm ci
npm run db:migrate:deploy
npm run db:generate -w packages/db
NEXT_PUBLIC_API_URL=https://app.example.com/api/v1 npm run build -w apps/web
exit
sudo systemctl restart leadmate-api leadmate-worker leadmate-web
```

Take a database backup before every update that includes a migration.
