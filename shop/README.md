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
npm run create-admin -w shop -- key      # prints WAREHOUSE_KEYS for the shop and SHOP_SYNC_* for the warehouse
SHOP_DATA_DIR=./shop/data WAREHOUSE_KEYS=<id>:<secret> npm run dev -w shop   # http://localhost:4100
# warehouse, in another terminal:
SHOP_SYNC_URL=http://127.0.0.1:4100 SHOP_SYNC_KEY_ID=<id> SHOP_SYNC_SECRET=<secret> npm run dev -w server
```

Without `SHOP_ADMIN_EMAIL`/`SHOP_ADMIN_PASSWORD`, a development administrator with a random
temporary password is printed at the first start.

Production uses `docker-compose.shop.yml` or `shop/Dockerfile`, with `shop/.env.example` for
the settings. It needs a PostgreSQL server (`SHOP_DATABASE_URL`), a secret and keys, and HTTPS
in front.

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
- Settings: `GET|PUT settings` (`publishMode`, `outOfStock`, `stockBuffer`,
  `snapshotMaxArchivePercent`, `storeMode`).
- Integration: `GET integration`, `GET integration/events`,
  `POST integration/held/:id/apply|discard`.
- Users and audit: `GET|POST|PATCH users`, `GET audit`.

**Store** (`/api/v1/store`, public, read-only):
- `GET products` (`q`, `category`, `brand`, `minPrice`, `maxPrice`, `available`, `sort`, `page`,
  `pageSize`);
- `GET products/:slug`, `GET categories`, `GET brands`, `GET settings`.
- Images: `GET /media/:id`. Health: `GET /health`.
