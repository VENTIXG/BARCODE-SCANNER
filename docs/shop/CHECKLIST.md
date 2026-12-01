# E-shop implementation checklist

This is the persistent record of what exists, so work continues reliably across sessions.

Statuses:
- **PASS**: built and tested.
- **PARTIAL**: part built; the rest is listed.
- **NOT STARTED**.
- **BLOCKED**: needs something only the owner can provide.

Evidence: [TEST_REPORT.md](TEST_REPORT.md).

## Phase 1: Architecture and foundation — PASS
- [x] Audit of the warehouse application.
- [x] Architecture and field ownership: [ARCHITECTURE.md](ARCHITECTURE.md).
- [x] Workspaces `shop/` (API) and `shop-web/` (admin and storefront). The shop has its own
  PostgreSQL and migrations 1–6.
- [x] Docker files, `.env.example`.

## Phase 2: Core backend — PASS
- [x] Products (shop fields), inventory (physical / reserved / available), movements, price
  history.
- [x] Brands and categories (tree), images (stored in PostgreSQL).
- [x] Staff authentication: cookies, CSRF header, lockout, temporary passwords, token
  versions.
- [x] Seven roles enforced on the server.
- [x] Audit log.
- [x] Two-step sign-in (TOTP) for staff, optional or required for administrators, with
  recovery codes and reset: PASS (1.6.1).
- [x] Resized images: WebP copies 320-1600 px made in the background, turned by EXIF
  orientation, served by /media/:id?w= with srcset on the storefront: PASS.
- [ ] Images in S3-compatible storage: NOT STARTED. Images (and their copies) are in
  PostgreSQL, which keeps backups in one file.

## Phase 3: Imports — PASS
- [x] Excel (.xlsx/.xls), CSV and XML files.
  - Greek and English column detection, editable mapping, saved templates.
  - Preview row by row, apply, history, CSV issue report.
- [x] Products the warehouse lacks are staged and exported as its five-column Excel. Stock is
  never changed by shop imports.
- [x] Images by URL, downloaded in the background, with SSRF protection.
- [x] Automatic XML/CSV feeds.
  - Schedule (5′ to daily), authentication header, change detection, snapshot vs
    incremental.
  - Safety limit; empty or broken feeds change nothing.
  - Pause, run now, run history, failure notifications.
- [x] XXE-proof XML parser; SSRF-protected downloads.

## Phase 4: Warehouse integration — PASS
- [x] Outbox filled by triggers, signed push, retries and backoff, coalescing, full
  comparison.
- [x] Events with ids, versions and per-event results; safety-held full lists; heartbeat.
- [x] Stock commitments: the warehouse collects them and posts a dispatch or receipt
  document exactly once.
  - It sends its new stock before acknowledging.
  - A refusal (not enough stock) flags the order.
- [x] Connection from the screens: PASS (1.6.0).
  - The shop admin makes keys: shown once, stored encrypted, revocable.
  - In the warehouse, Settings → E-shop: checked before it is saved, applied without a
    restart, with the queue status and actions.
  - Tested in the browser test.

## Phase 5: Admin dashboard — PASS
- [x] Dashboard, products, product page, orders, customers, categories and brands.
- [x] Shipping, VAT, coupons; imports and feeds; warehouse sync.
- [x] Notifications and e-mails; users and audit; settings.
- [x] Greek interface, mobile layout, light and dark.

## Phase 6: E-commerce backend — PASS
The external pieces are listed as BLOCKED below.
- [x] Customers (accounts, addresses, verification and reset links).
- [x] GDPR: customers download their data and delete their account; staff do both on request
  (deletion: administrators only); orders are kept, detached, for the tax records: PASS.
- [x] Guest and customer carts, merged at sign-in.
- [x] Server-side pricing and VAT; discounts; shipping; COD fee.
- [x] Atomic reservations (the last unit sold once); expiry; cancellations; returns;
  refunds.
- [x] Payments: cash on delivery, bank transfer, card through Stripe Checkout.
  - Signed webhooks, processed once, amount checked.
  - Tested against an imitation of Stripe's API.
- [ ] **BLOCKED**: Stripe in test mode with real keys. Needs the owner's Stripe account.
- [x] Sending e-mail over SMTP: PASS (1.6.0).
  - Set in the admin, and checked before it is saved; or set in the environment.
  - A background queue with retries, giving up with a notification.
  - Messages can be sent again from the admin, and a test message sent.
  - Tested with a local mail server, also in the browser test.
  - Sending to real mailboxes needs the owner's e-mail account.
- [x] Tracking links: per shipping method the courier and its tracking page (a template the
  owner copies from the courier's site), in the shipping e-mail and on the order pages: PASS.
- [ ] Courier integrations (ACS, ELTA …: vouchers, automatic numbers): NOT STARTED. Needs the
  owner's courier accounts. Tracking numbers are entered by hand.
- [x] Receipt or invoice at checkout (company, Greek tax number with its check digit, tax
  office, activity), and an Excel file of a period's orders for the accountant (orders, VAT
  per rate, lines, refunds; local time): PASS.
- [ ] Issuing legal receipts and invoices, myDATA: NOT STARTED. Needs the accountant's
  invoicing provider.

## Phase 7: Storefront — PASS
- [x] Home, catalog, categories, brands, search (accent-insensitive, SKU and barcode),
  filters, sorting, pagination.
- [x] Product page with sizes; cart; checkout; order page; account; information pages;
  coming-soon mode.
- [x] SEO from the server: title, description, canonical, Open Graph, Product structured
  data; robots.txt; sitemap.xml.
- [ ] Language switch (English): NOT STARTED. Texts are Greek in the components.
- [x] Product feeds for Skroutz (their XML specification, with size variations) and Google
  Merchant Center (RSS with the g: namespace), with a readiness report in the admin: PASS.
  BestPrice: its specification is only available to merchants; not checked.

## Phase 8–9: Hardening and deployment — PARTIAL
- [x] Tests on the built-in PostgreSQL and on a PostgreSQL server; a real-browser test; CI
  runs them all.
- [x] 50,000-product measurement on PostgreSQL 16, with two bottlenecks found and fixed: PASS (see the test report).
- [x] Concurrent shoppers (`e2e/load.mts`): 100 shoppers browsing, searching, adding to carts
  and checking out on PostgreSQL, 0 errors, 358 requests per second on 4 shared cores, the last
  units never oversold; a slow search found and fixed (150× faster): PASS.
- [ ] 100,000 products: NOT TESTED (50,000 measured).
- [x] Automated shop backups: PASS (1.6.0).
  - Daily, with retention; made now and downloaded in the admin.
  - Restore from the server's command line, all or nothing, after a safety backup.
  - Restore drills in the tests: exact round trip on both engines, and between them.
- [x] Docker image of the shop built and run with PostgreSQL and HTTPS (Caddy): PASS (1.6.0).
  `deploy/test/shop-docker.sh` runs in CI on every change.
- [ ] **BLOCKED**: production deployment. Needs a server or VPS and a domain.
- [ ] Rate limiting with a shared store (several shop instances): NOT STARTED. Fine for one
  instance.
- [x] Security checks on every change (CI): dependency audit, CodeQL with a gate on high and
  critical findings, OWASP ZAP scan of the shop in Docker: PASS (1.6.1).
- [x] Route matrix: every admin route as every role, without a session, without the CSRF
  header: PASS (1.6.1).
- [ ] **BLOCKED**: external penetration test of the deployed shop. Needs the real deployment.

## Acceptance tests (specification §32)

| Test | Status |
|---|---|
| A Product creation | PASS |
| B Quantity update, with reservations | PASS |
| C Out of stock (show / hide) | PASS |
| D Restocking | PASS |
| E Price update (and override) | PASS |
| F Product removal | PASS |
| G Excel import | PASS (warehouse import → shop; shop content import) |
| H XML synchronization | PASS |
| I Duplicate events | PASS |
| J Offline recovery | PASS |
| K Concurrent orders for the last unit | PASS (5 buyers → 1 order) |
| L Malformed or empty feed | PASS |
| M Persistence across restarts | PASS |
| N Authorization (customer vs admin, roles) | PASS |
| O Historical order integrity | PASS |
| P Content preservation | PASS |

## Needed from the owner before going live
- Hosting (server or VPS with Docker), a domain with HTTPS.
- Stripe account (or another card provider), and bank details for transfers.
- An e-mail account the shop sends from (SMTP).
- Accountant: VAT rates, invoicing (myDATA), legal texts.
- Courier choice.

## Changelog
- **2026-12-01, 1.6.1**:
  - two-step sign-in for staff (and in the warehouse app);
  - all known dependency vulnerabilities fixed; security checks in CI;
  - 750+ new security tests; fixes from CodeQL and ZAP.
- **2026-12-01, 1.6.0**:
  - the warehouse connection set up from the two screens;
  - real e-mail (SMTP) with a sending queue;
  - daily backups with download and restore;
  - Docker with HTTPS, tested in CI;
  - admin notifications in Greek.
- **2026-12-01, part 4**: imports and feeds (Phase 3); guides.
- **2026-12-01, part 3**: admin dashboard and storefront (`shop-web`), server-side SEO.
- **2026-12-01, part 2**: orders, carts, payments, reservations, warehouse dispatches.
- **2026-12-01, part 1**: foundation and warehouse integration.
