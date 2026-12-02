# Deploying the e-shop

Status: **prepared, not deployed.** Nothing has been put on a public server; that needs the
owner's hosting and domain. Both ways below are run for real by CI on every change, with
Docker:
- the one-command installation, its updates and rollbacks, backups and cloud copies
  (`deploy/test/shop-lifecycle.sh`);
- the Docker Compose setup: database, backups, restore, HTTPS (`deploy/test/shop-docker.sh`).

## One command on a new server (recommended)

The shop gets its own server: it is public, the warehouse is not. Any VPS with Ubuntu 22.04/24.04
or Debian 12/13, x86_64 or arm64, 2 GB of memory or more (e.g. Hetzner CX22, DigitalOcean,
Contabo). The installer is published with every release from 1.7.0 on.

1. At the domain's provider, make a DNS **A** record for the domain (e.g. `katastima.gr`)
   pointing to the server's IP address, and one for `www.katastima.gr` too.
2. On the server, as root (SSH):

   ```bash
   curl -fsSL https://github.com/ventixg/barcode-scanner/releases/latest/download/install-shop.sh | sudo bash
   ```

   It asks for the domain and the administrator's e-mail. Then, by itself:
   - Docker, the shop and its own PostgreSQL (never reachable from outside), HTTPS with a
     Let's Encrypt certificate (Caddy), and `www.` sent to the main address when its DNS
     points here;
   - random secrets in `/opt/warehouse-shop/.env` (readable by root only), and the
     administrator's password, shown once;
   - a backup every day, an update every night at 04:00 (a backup first, back to the previous
     version by itself if the new one does not start), a check every 5 minutes;
   - security updates of the operating system, swap on small servers, the firewall's ports.

   Without questions, e.g. as "user data" when the server is created:

   ```bash
   curl -fsSL https://github.com/ventixg/barcode-scanner/releases/latest/download/install-shop.sh | SHOP_DOMAIN=katastima.gr SHOP_ADMIN_EMAIL=owner@katastima.gr bash -s -- --yes
   ```
3. Open `https://katastima.gr/admin`, sign in, and go on from step 4 of the next section.
4. Keep a copy of `/opt/warehouse-shop/.env` somewhere safe, off the server: moving the shop to
   another server needs it.

Running the installer again repairs the installation and updates it; data and settings stay.

### Server commands

| Command | What it does |
|---|---|
| `sudo eshop status` | address, version, health, backups, cloud copies, free space |
| `sudo eshop update` | the newest version now (the same steps as the nightly update) |
| `sudo eshop rollback` | back to the version that ran before the last update |
| `sudo eshop backup` | a backup now, in `/opt/warehouse-shop/data/backups` |
| `sudo eshop restore <file>` | replace the data with a backup (the current data is kept as a copy) |
| `sudo eshop reset-password <email>` | a temporary password for a staff account, changed at the next sign-in |
| `sudo eshop reset-two-factor <email>` | turn off two-step sign-in (phone and recovery codes lost) |
| `sudo eshop offsite` | copies of the backups in cloud storage (questions; see below) |
| `sudo eshop offsite-restore [name]` | a backup brought back from cloud storage and restored |
| `sudo eshop auto-update on [HH:MM]` / `off` | the nightly updates and their time |
| `sudo eshop logs` · `start` · `stop` · `restart` | the shop's messages, and starting or stopping it |

Settings changed by hand in `.env` apply with `sudo eshop restart`. Other names of the shop
go in `SHOP_REDIRECT_DOMAINS` (comma separated), each sent to the main address.

### Copies in cloud storage

`sudo eshop offsite` asks for an S3-compatible bucket and its keys (Backblaze B2, Cloudflare
R2, AWS S3, Wasabi and others), checks them, and uploads a first copy. From then on every
backup goes up too, and the bucket keeps the newest 60 (`S3_KEEP`).
- With a passphrase, the copies are encrypted on the server (AES-256-GCM) before they leave
  it. Without the passphrase they cannot be opened: keep it off the server.
- The admin shows the last upload and any error under **Settings → Backups**, with a button to
  upload now.

### Moving to a new server, or after losing one

1. Install the new server with the old `.env`'s `SHOP_JWT_SECRET` and `SHOP_SECRETS_KEY`, so
   the secrets stored in the data (mail password, warehouse keys) stay readable:

   ```bash
   curl -fsSL https://github.com/ventixg/barcode-scanner/releases/latest/download/install-shop.sh | sudo env SHOP_JWT_SECRET='…' SHOP_SECRETS_KEY='…' bash
   ```
2. Bring the data back:
   - from cloud storage: `sudo eshop offsite` with the same bucket (and passphrase), then
     `sudo eshop offsite-restore`;
   - or from a downloaded backup: `sudo eshop restore /path/to/eshop_….jsonl.gz`.
3. Point the domain's DNS to the new server. In the warehouse app, press **Send everything
   again** (Settings → E-shop).

## By hand, with Docker Compose

For a server you already run (another reverse proxy, other services next to it).

### What is needed

- A Linux server or VPS with Docker (Compose 2.24 or newer).
- A domain, e.g. `shop.example.com`, whose DNS A record points to the server; ports 80 and 443
  open.
- An e-mail account the shop sends from (any SMTP: a hosting mailbox, Google Workspace or
  Gmail with an app password, a transactional provider).
- A Stripe account, only for card payments.

### Steps

1. Copy the settings and fill them in: `cp shop/.env.example shop/.env`.
   - `SHOP_DB_PASSWORD`: a long random string (`openssl rand -hex 24`).
   - `SHOP_JWT_SECRET`: `openssl rand -hex 48`.
   - `SHOP_ADMIN_EMAIL`, `SHOP_ADMIN_PASSWORD`: the first administrator, created once.
   - `SHOP_DOMAIN=shop.example.com` and `SHOP_PUBLIC_URL=https://shop.example.com`.
   - For cards: `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Use test keys first.
2. Start the shop with HTTPS:

   ```bash
   docker compose -f docker-compose.shop.yml --env-file shop/.env --profile https up -d --build
   ```

   Caddy gets the certificate by itself, redirects plain HTTP and sets HSTS. The database
   port is never published.
   - Without `--profile https` the shop listens on `127.0.0.1:4100` only, for a reverse proxy
     you already run.
3. Open `https://shop.example.com/admin` and sign in.
4. **Settings → E-mail (SMTP):** server, port, security, account and sender.
   - The connection and sign-in are checked before anything is saved.
   - Then send a test message from the same card.
5. **Warehouse sync → New key** in the shop admin. Then, in the warehouse app,
   **Settings → E-shop**:
   - paste the three values (address, key id, secret);
   - press **Check connection**, then **Connect**.

   Every product is sent at once, then every change within about a second.
6. Stripe webhook: `https://shop.example.com/api/v1/payments/stripe/webhook`, with these
   events:
   - `checkout.session.completed`;
   - `checkout.session.expired`;
   - `checkout.session.async_payment_succeeded`;
   - `checkout.session.async_payment_failed`.
7. Before opening: shipping methods, VAT rates, legal pages (see [ADMIN_GUIDE.md](ADMIN_GUIDE.md)),
   then **Settings → Public page: Open**.

Updating: `git pull`, then the same `up -d --build`. Migrations run at start. They only add
tables and columns; they never delete data.

## Backups

The shop backs up its database **every day** and keeps the newest 14 (`SHOP_BACKUP_KEEP`):
in `/opt/warehouse-shop/data/backups` on an installed server, in the `shop-data` volume
(`/data/backups`) with Docker Compose. The commands below are for Docker Compose; an installed
server has `sudo eshop backup | restore | offsite` (above).
- Administrators make one now and download them in **Settings → Backups**. Downloads are
  recorded in the history.
- A failed automatic backup appears in the admin's notifications.

Keep copies **off the server**. Either download one from the admin regularly, or copy them
from the server:

```bash
docker compose -f docker-compose.shop.yml --env-file shop/.env cp shop:/data/backups ./shop-backups
```

**Restore** is done on the server only, never from the browser, so that a stolen admin
session cannot replace the shop's data:

```bash
# a backup from the volume:
docker compose -f docker-compose.shop.yml --env-file shop/.env exec shop node shop/dist/cli.js restore /data/backups/eshop_2026-12-01_031500_auto.jsonl.gz
# or a downloaded one, copied in first:
docker compose -f docker-compose.shop.yml --env-file shop/.env cp ./eshop_….jsonl.gz shop:/data/backups/
```

What the restore does:
1. It checks the whole file first, and shows its date and contents.
2. It asks for `YES` (or takes `--yes`).
3. It backs up the current data (`…_before-restore`).
4. It replaces everything in one transaction: on any error nothing changes.
5. It signs everyone out.

After a restore, press **Send everything again** in the warehouse app (Settings → E-shop), so
that the shop gets the current stock and prices.

Notes:
- A backup holds customers' details and password hashes: keep the copies safe.
- The secrets entered in the admin (mail password, warehouse keys) are in it, encrypted with
  `SHOP_SECRETS_KEY` (or `SHOP_JWT_SECRET`). On a server with another key, enter them again.
- Backups restore on the same or a newer version of the shop, on the built-in database or a
  PostgreSQL server.
- A `pg_dump` of the `shop-db` container works too, for those who prefer it.

## Environment variables

| Variable | Purpose |
|---|---|
| `SHOP_DATABASE_URL` | PostgreSQL of the shop (set by the compose file) |
| `SHOP_JWT_SECRET` | sessions; at least 32 characters |
| `SHOP_SECRETS_KEY` | optional: the key of the secrets entered in the admin (default: derived from `SHOP_JWT_SECRET`) |
| `SHOP_PUBLIC_URL` | the public address, for links in e-mails and payments (or Settings → Store) |
| `SHOP_DOMAIN` | the domain Caddy serves with HTTPS (profile `https`) |
| `SHOP_REDIRECT_DOMAINS` | optional: other names (e.g. `www.`), each sent to `SHOP_DOMAIN` with its own certificate |
| `SHOP_ADMIN_EMAIL`, `SHOP_ADMIN_PASSWORD` | the first administrator, created once |
| `SHOP_SMTP_HOST`, `_PORT`, `_SECURITY`, `_USER`, `_PASSWORD`, `_FROM`, `_FROM_NAME` | optional: the mail server, instead of Settings → E-mail |
| `WAREHOUSE_KEYS` | optional: warehouse keys `id:secret`, instead of keys made in the admin |
| `SHOP_BACKUP_DIR`, `SHOP_BACKUP_KEEP` | backup folder (`/data/backups` in the image) and how many to keep (14) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | card payments |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PREFIX`, `S3_KEEP`, `BACKUP_PASSPHRASE` | optional: copies of the backups in cloud storage (`eshop offsite` sets them) |
| `SHOP_STORE_ORIGINS` | another site that reads the store API from a browser (CORS) |

## Environments

- **Development**: built-in PostgreSQL (`SHOP_DATA_DIR`), and a random temporary admin
  password. Backups go to `SHOP_DATA_DIR/backups`. Stop the shop before restoring there:
  `npm run cli -w shop -- restore <file>`.
- **Tests**: in memory, or `TEST_DATABASE_URL`.
- **Staging and production**: separate `.env` files and databases. Demo data is never loaded.
- `NODE_ENV=production` (the image) refuses to start without `SHOP_DATABASE_URL` and
  `SHOP_JWT_SECRET`, and creates no default administrator.
