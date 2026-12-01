# E-shop test report

**Date:** 2026-12-01.

**Environment:**
- Linux container, Node 22.23.
- Built-in PostgreSQL (PGlite 0.5.8) and a PostgreSQL 16.15 server.
- Chromium (Playwright) for the browser test.

Every number below comes from runs in this environment.

## Automated tests

| Suite | Result |
|---|---|
| `shop/tests/sync.test.ts`: warehouse receiver (signatures, replay, versions, duplicates, ownership, held lists, roles) | 20 passed |
| `shop/tests/warehouse-e2e.test.ts`: real warehouse server → real shop over HTTP (A–G, I, J, M, P) | 14 passed |
| `shop/tests/commerce-e2e.test.ts`: orders with the real warehouse and an imitation of Stripe's API | 19 passed |
| `shop/tests/imports.test.ts`: XXE, SSRF, Excel/CSV/XLS/XML imports, staged products, images, feeds (H, L) | 16 passed |
| `shop/tests/web.test.ts`: robots, sitemap, server-rendered SEO | 3 passed |
| **Shop total** | **72 / 72** on the built-in DB, **72 / 72** on PostgreSQL 16 |
| `server/tests/*`: warehouse, including the outbox (11) | 250 passed, 6 skipped (S3 tests; they run in CI) |
| `e2e/shop.e2e.mjs`: real browser (see below) | passed |
| Typecheck: server, client, shop, shop-web | passed |

## Browser test, step by step (`e2e/shop.e2e.mjs`)

1. **Warehouse.** A product is created through its API: `E2E 100`, barcode
   `0012345678905`, 3 pieces, 59.90.
2. **Shop admin** (desktop):
   - the product appears;
   - a title and short description are written, a PNG image is uploaded, the product is
     published;
   - a shipping method is created (3,50 €, free over 50 €, cash-on-delivery fee 2 €);
   - the store is opened.
3. **Import center:**
   - a Greek CSV is uploaded and previewed (1 change, 1 new for the warehouse) and applied;
   - the new product is listed for the warehouse with the Excel download.
4. **Storefront** (phone viewport):
   - the product page has server-rendered Product structured data (price 59.90, InStock)
     and no purchase price;
   - 2 pieces go into the cart (119,80 €);
   - checkout with cash on delivery shows 121,80 € (free shipping plus 2,00 €);
   - the order is placed.
5. **Warehouse.** It made the dispatch document by itself: stock 3 → 1.
6. **Admin.** The order shows "Βγήκε από την αποθήκη" and is shipped with ACS-998877; the
   customer's order page shows the tracking number.

Measured in the earlier manual run with separate processes: a stock change reached the shop
database in 544–651 ms.

## Not tested
- Real Stripe (test-mode keys): BLOCKED on the owner's account. The integration is tested
  against an imitation of Stripe's API (sessions, signed webhooks, refunds).
- E-mail delivery: no provider configured. Messages are stored and shown as not sent.
- Docker images of the shop: no Docker daemon in this container.
- Load: 10k–100k products in the shop.
- The warehouse desktop app connected to a shop.
