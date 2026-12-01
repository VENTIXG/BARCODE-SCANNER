# E-shop backend

Catalog, inventory and the receiver of the warehouse's automatic synchronization, with an
admin API (staff) and a public store API (storefront).

Design: [docs/shop/ARCHITECTURE.md](../docs/shop/ARCHITECTURE.md).
Integration: [WAREHOUSE_INTEGRATION.md](../docs/shop/WAREHOUSE_INTEGRATION.md).
Status: [CHECKLIST.md](../docs/shop/CHECKLIST.md).
Imports: [IMPORT_GUIDE.md](../docs/shop/IMPORT_GUIDE.md).
Admin guide (Greek): [ADMIN_GUIDE.md](../docs/shop/ADMIN_GUIDE.md).
Deployment: [DEPLOYMENT.md](../docs/shop/DEPLOYMENT.md).
Tests: [TEST_REPORT.md](../docs/shop/TEST_REPORT.md).
Security: [SECURITY.md](../docs/shop/SECURITY.md).

The web pages (admin at `/admin`, storefront at `/`) are in `shop-web/` and are served by this
server once built (`npm run shop:build`).

## Run (development)

```bash
npm ci                                   # once, at the repository root
npm run shop:build                       # the admin and storefront pages
SHOP_DATA_DIR=./shop/data npm run dev -w shop      # http://localhost:4100/admin
npm run dev                              # the warehouse, in another terminal
```

Then connect them from the screens:
1. Shop admin → *Warehouse sync → New key*.
2. Warehouse → *Settings → E-shop*: paste the values, press *Check connection*, then
   *Connect*.

Without `SHOP_ADMIN_EMAIL`/`SHOP_ADMIN_PASSWORD`, a development administrator is created at the
first start. Its random temporary password goes to `SHOP_DATA_DIR/first-admin-password.txt`;
the log shows only where.

Production: `docker-compose.shop.yml` (PostgreSQL, backups volume, HTTPS with Caddy). The
settings are in `shop/.env.example`; see [DEPLOYMENT.md](../docs/shop/DEPLOYMENT.md).

## Commands

`node shop/dist/cli.js …` (or `npm run cli -w shop -- …` during development):

| Command | What it does |
|---|---|
| `create-admin <email>` | an administrator (password asked, or `SHOP_ADMIN_PASSWORD`) |
| `create-admin key` | a warehouse key pair for `WAREHOUSE_KEYS` |
| `backup` | a backup now, into `SHOP_BACKUP_DIR` |
| `restore <file> [--yes]` | replaces all data with a backup, after backing up the current data |

Background work in the server process:
- e-mail queue: every 5 s;
- expired reservations: every minute;
- feeds and image downloads: every 30 s;
- daily backup: checked every 30 minutes.

## Tests

`npm test -w shop` runs on the built-in PostgreSQL.
`TEST_DATABASE_URL=postgres://… npm test -w shop` runs on a PostgreSQL server.
The end-to-end tests start the real warehouse server in the same process.

## API overview

**Integration** (`/api/v1/integrations/warehouse`, signed):
- `POST /events`, `/bulk-sync`, `/products`, `/inventory`, `/reconcile`;
- `PATCH` and `DELETE /products/:externalId`;
- `GET /status`, `/sync-history`.

**Admin** (`/api/admin`, cookie session + `X-Shop-CSRF: 1` on changes):

- `auth/login`, `auth/logout`, `auth/me`, `auth/change-password`
- `GET dashboard`
- Products:
  - `GET products` (`q`, `status`, `stock`, `review`, `sort`, `page`), `GET products/:id`;
  - `PATCH products/:id` (shop-owned fields only);
  - `POST products/:id/publish|unpublish|archive|restore`, `POST products/bulk`;
  - `GET products/:id/stock-history|price-history`.
- Images: `POST|GET products/:id/images`, `PATCH|DELETE images/:id`.
- Brands and categories: `GET|POST|PATCH|DELETE brands`, the same for `categories`.
- Settings: `GET|PUT settings` (store, products and stock, payments, pages).
- E-mail:
  - `GET|PUT|DELETE email-settings`; PUT checks the server before saving;
  - `POST email-settings/test`;
  - `GET emails` (`status`), `POST emails/:id/send`.
- Backups: `GET|POST backups`, `GET backups/:name` (download). There is no restore route.
- Integration: `GET integration`, `GET integration/events`,
  `POST integration/held/:id/apply|discard`;
  `GET|POST integration/keys`, `POST integration/keys/:keyId/revoke`.
- Users and audit: `GET|POST|PATCH users`, `GET audit`.

**Store** (`/api/v1/store`, public, read-only):
- `GET products` (`q`, `category`, `brand`, `minPrice`, `maxPrice`, `available`, `sort`, `page`,
  `pageSize`);
- `GET products/:slug`, `GET categories`, `GET brands`, `GET settings`.
- Images: `GET /media/:id`. Health: `GET /health`.
