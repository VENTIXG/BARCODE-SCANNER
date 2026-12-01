# Deploying the e-shop

Status: **prepared, not deployed.** Nothing has been put on a public server; that needs the
owner's hosting and domain.

## What is needed

- A Linux server or VPS with Docker.
- A domain, e.g. `shop.example.com`, pointing to it.
- Keys:
  - a Stripe account, only for card payments;
  - an e-mail provider, before e-mails can actually be sent (today they are kept in the admin
    and not sent).

## Steps

1. `cp shop/.env.example shop/.env` and fill it in:
   - `SHOP_DB_PASSWORD`;
   - `SHOP_JWT_SECRET` (`openssl rand -hex 48`);
   - `WAREHOUSE_KEYS` (`npm run create-admin -w shop -- key`);
   - `SHOP_ADMIN_EMAIL`, `SHOP_ADMIN_PASSWORD`;
   - `SHOP_PUBLIC_URL=https://shop.example.com`;
   - for cards: `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Use test keys first.
2. `docker compose -f docker-compose.shop.yml --env-file shop/.env up -d --build`. The shop
   listens on 127.0.0.1:4100 only.
3. HTTPS in front, with the same Caddy pattern as the warehouse (`deploy/server/caddy`):
   `shop.example.com { reverse_proxy 127.0.0.1:4100 }`.
4. Stripe webhook: `https://shop.example.com/api/v1/payments/stripe/webhook`, events:
   - `checkout.session.completed`;
   - `checkout.session.expired`;
   - `checkout.session.async_payment_succeeded`;
   - `checkout.session.async_payment_failed`.
5. Warehouse: set `SHOP_SYNC_URL=https://shop.example.com`, `SHOP_SYNC_KEY_ID` and
   `SHOP_SYNC_SECRET`.
   - Server installation: the `.env` of `deploy/server`.
   - Development: the environment.
   - Restart the warehouse. The first connection sends every product.

## Backups

- The shop database is a normal PostgreSQL. Back it up with
  `docker compose -f docker-compose.shop.yml exec shop-db pg_dump -U shop shop | gzip > shop-$(date +%F).sql.gz`
  on a daily timer, and keep copies off the server.
- Restore with `gunzip -c file | docker compose … exec -T shop-db psql -U shop shop` into an
  empty database.
- The warehouse can always resend the whole catalog: `POST /api/shop-sync/full-sync`.
  Orders, customers and shop content exist only in the shop's database, so its backup is
  essential.
- No automatic backup schedule for the shop is included yet (see the checklist).

## Environments

- **Development**: built-in PostgreSQL (`SHOP_DATA_DIR`) and a random temporary admin
  password.
- **Tests**: in memory, or `TEST_DATABASE_URL`.
- **Staging and production**: separate `.env` files and databases. Demo data is never loaded.
- `NODE_ENV=production` refuses to start without `SHOP_DATABASE_URL` and `SHOP_JWT_SECRET`,
  and creates no default administrator.
