# Deploying the e-shop

Status: **prepared, not deployed.** Nothing has been put on a public server; that needs the
owner's hosting and domain. The whole Docker setup below (database, backups, restore, HTTPS)
is run for real by CI on every change (`deploy/test/shop-docker.sh`).

## What is needed

- A Linux server or VPS with Docker (Compose 2.24 or newer).
- A domain, e.g. `shop.example.com`, whose DNS A record points to the server; ports 80 and 443
  open.
- An e-mail account the shop sends from (any SMTP: a hosting mailbox, Google Workspace or
  Gmail with an app password, a transactional provider).
- A Stripe account, only for card payments.

## Steps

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

The shop backs up its database **every day** into the `shop-data` volume (`/data/backups`) and
keeps the newest 14 (`SHOP_BACKUP_KEEP`).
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
| `SHOP_ADMIN_EMAIL`, `SHOP_ADMIN_PASSWORD` | the first administrator, created once |
| `SHOP_SMTP_HOST`, `_PORT`, `_SECURITY`, `_USER`, `_PASSWORD`, `_FROM`, `_FROM_NAME` | optional: the mail server, instead of Settings → E-mail |
| `WAREHOUSE_KEYS` | optional: warehouse keys `id:secret`, instead of keys made in the admin |
| `SHOP_BACKUP_DIR`, `SHOP_BACKUP_KEEP` | backup folder (`/data/backups` in the image) and how many to keep (14) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | card payments |
| `SHOP_STORE_ORIGINS` | another site that reads the store API from a browser (CORS) |

## Environments

- **Development**: built-in PostgreSQL (`SHOP_DATA_DIR`), and a random temporary admin
  password. Backups go to `SHOP_DATA_DIR/backups`. Stop the shop before restoring there:
  `npm run cli -w shop -- restore <file>`.
- **Tests**: in memory, or `TEST_DATABASE_URL`.
- **Staging and production**: separate `.env` files and databases. Demo data is never loaded.
- `NODE_ENV=production` (the image) refuses to start without `SHOP_DATABASE_URL` and
  `SHOP_JWT_SECRET`, and creates no default administrator.
