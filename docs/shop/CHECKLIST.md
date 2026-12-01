# E-shop implementation checklist

The persistent record of what exists, so work continues reliably across sessions. Statuses:
**PASS** (built and tested), **PARTIAL** (part built, the rest listed), **NOT STARTED**,
**BLOCKED** (needs something only the owner can provide). Test evidence:
[TEST_REPORT.md](TEST_REPORT.md).

## Phase 1: Architecture and foundation — PASS

- [x] Audit of the warehouse application.
  - Express 5, TypeScript, PostgreSQL / PGlite, React 19 / Vite.
  - Products with sizes as child products.
  - Stock only through `inventory_transactions`.
  - Every write already serialized.
- [x] Architecture, field ownership and decisions: [ARCHITECTURE.md](ARCHITECTURE.md).
- [x] `shop/` workspace, its own PostgreSQL database and migrations, Dockerfile and
  `docker-compose.shop.yml`, `.env.example`.

## Phase 2: Core backend — PARTIAL

- [x] Products (shop fields), inventory (physical / reserved / available), movements, price
  history: PASS.
- [x] Brands, categories (tree, no cycles): PASS (API; tests cover create and assign).
- [x] Staff authentication:
  - httpOnly SameSite=strict cookie and a CSRF header;
  - lockout after 5 failures;
  - temporary passwords must be changed;
  - logout ends every session.
  - Status: PASS.
- [x] Roles and permissions enforced on the server (7 roles); purchase prices restricted:
  PASS.
- [x] Audit log of admin actions: PASS (written; list endpoint).
- [ ] Multi-factor authentication for administrators: NOT STARTED.
- [ ] Password reset by e-mail: NOT STARTED (needs the e-mail provider).
- [ ] Image storage in S3-compatible object storage: NOT STARTED.
  - Images are in PostgreSQL today, as in the warehouse.
  - No resizing or optimisation yet.

## Phase 3: Imports in the shop — NOT STARTED

Excel products already reach the shop **through the warehouse import** (Test G, PASS).

Not started:

- [ ] Shop-side Excel/CSV/XML import center with mapping templates, preview and history.
- [ ] Automatic XML feeds:
  - schedule, XXE and SSRF protection, snapshot vs incremental, pause;
  - feeds that change stock must go through the warehouse (it owns stock).

## Phase 4: Warehouse integration — PASS

- [x] Transactional outbox in the warehouse (triggers; every write path) and the sender:
  - retries and backoff up to 1 h, nothing dropped;
  - coalescing;
  - status, retry and full-sync endpoints.
- [x] Signed API (HMAC, timestamp window, replay protection, key rotation) and rate limit.
- [x] Events:
  - product.created / updated / restored / archived;
  - inventory.updated / adjusted;
  - price.updated;
  - catalog.snapshot.
- [x] Event ids (duplicates), versions (out of order), per-event results, sync history.
- [x] Full comparison with safety limits (empty list or too many missing → held for an
  administrator).
- [x] Backup restore in the warehouse → full list sent.
- [ ] A warehouse screen for the connection.
  - Today: `.env` plus the `/api/shop-sync` API.
  - The desktop app has no settings field yet: NOT STARTED.
- [ ] Notifications (e-mail) for failing deliveries and held lists: NOT STARTED.
  - They are visible in both admin APIs.

## Phase 5: Admin dashboard (UI) — NOT STARTED

The **admin API** is complete for products, publication, bulk actions, images, brands,
categories, settings, integration, users and audit (PASS).

The **web interface** that uses it is not built yet. Until then products can only be managed
through the API, so this is the next priority.

## Phase 6: E-commerce backend — NOT STARTED

Customers, carts, checkout with server-side prices, atomic reservations (the `reserved` column
and the availability formula exist and are tested), orders, payments (Stripe or another
provider; bank transfer; cash on delivery), shipping, taxes, discounts, returns and refunds.

## Phase 7: Storefront — NOT STARTED

The public read API exists (PASS):

- list with search (accent-insensitive, SKU or barcode), category / brand / price filters,
  sorting and pagination;
- product page with sizes and images;
- categories, brands, store mode.

## Phase 8–9: Hardening and deployment — PARTIAL

- [x] Tests on the built-in PostgreSQL and on a PostgreSQL server; CI runs them.
- [ ] Load tests at 10k / 50k / 100k products for the shop: NOT STARTED.
- [ ] Shop backups (pg_dump schedule) and restore drill: NOT STARTED.
- [ ] HTTPS reverse proxy for the shop (reuse `deploy/server/caddy`): NOT STARTED.
- [ ] Docker images built and run: NOT TESTED. No Docker daemon in the development container;
  CI builds the warehouse image.

## Acceptance tests (specification §32)

| Test | Status |
|---|---|
| A Product creation | PASS |
| B Quantity update | PASS (reservations set directly: orders not built) |
| C Out of stock (show / hide) | PASS |
| D Restocking | PASS |
| E Price update (and override) | PASS |
| F Product removal (inactive / deleted → archived) | PASS |
| G Excel import (through the warehouse) | PASS |
| H XML synchronization | NOT STARTED |
| I Duplicate events | PASS |
| J Offline recovery | PASS |
| K Concurrent orders | NOT STARTED (no orders yet) |
| L Malformed or empty full list | PASS for the warehouse product list; NOT STARTED for XML feeds |
| M Persistence across restarts | PASS |
| N Authorization (staff roles, no session) | PASS. Customer accounts: NOT STARTED |
| O Historical order integrity | NOT STARTED (no orders yet) |
| P Content preservation | PASS |

## Needed from the owner before going live

- Hosting for the shop: a server or VPS with Docker, a PostgreSQL database, and a domain with
  HTTPS.
- Payment provider account (e.g. Stripe), plus bank details for transfers.
- E-mail provider (SMTP or an API) for order and password e-mails.
- Greek VAT, invoicing (myDATA) and legal texts, verified by the accountant.
- Courier choice for shipping integration.

## Changelog

- **2026-12-01**: Phase 1 and the warehouse integration (Phase 4).
  - Shop core backend: catalog, inventory, admin API, store read API.
  - Warehouse outbox and sender (migration 103).
  - Documentation and tests.
