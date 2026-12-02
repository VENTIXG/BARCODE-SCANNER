# E-shop test report

**Date:** 2026-12-02 (version 1.7.0).

**Environment:**
- Linux container, Node 22.23.
- Built-in PostgreSQL (PGlite 0.5.8) and a PostgreSQL 16.15 server. CI also runs every suite
  on PostgreSQL 18.
- Chromium (Playwright) for the browser test.
- Docker 29.9: the shop image with PostgreSQL 18.7 and Caddy 2.11; OWASP ZAP (stable release
  of 2026-11-03); VersityGW 1.8.0 as the S3-compatible cloud storage.

Every number below comes from runs in this environment. CI runs the same suites on every
change.

## Automated tests

| Suite | Result |
|---|---|
| `sync.test.ts`: the warehouse receiver (signatures, replay, versions, duplicates, ownership, held lists, roles, sizes before their parent) | 21 passed |
| `warehouse-e2e.test.ts`: real warehouse server → real shop over HTTP (A–G, I, J, M, P) | 14 passed |
| `connection-e2e.test.ts`: connecting from Settings → E-shop with a key made in the shop admin; every wrong value explained; survives a restart | 6 passed |
| `keys.test.ts`: integration keys made, listed without secrets, revoked; secrets encrypted at rest | 5 passed |
| `commerce-e2e.test.ts`: orders with the real warehouse and an imitation of Stripe's API | 19 passed |
| `email.test.ts`: mail server checked before saving, queue, retries, refusals, outages, 48-hour limit, sending again, environment settings, error wording | 24 passed |
| `backup.test.ts`: exact round trip of every table, sign-out, damaged and newer files refused, older backups, retention, admin routes; PostgreSQL ↔ built-in in both directions | 11 passed |
| `offsite.test.ts`: copies in cloud storage: encryption (a wrong passphrase refused), the first and later uploads, the bucket keeping `S3_KEEP`, the admin's view and upload, a new server restoring from the bucket, failures recorded and cleared | 9 passed |
| `security.test.ts`: every admin route as every role, without a session and without the CSRF header; customers' data isolation; forged, expired and cross-audience tokens; headers, CSP, cookies, CORS; body limits, malformed input, SQL and wildcards in searches; disguised uploads; rate limits; no private field in the store API | 559 passed |
| `two-factor.test.ts`: RFC 6238 vectors, set-up, tickets, replay, recovery codes, lockout, required for administrators (only by one who uses it, and then not turned off), reset | 16 passed |
| `cli.test.ts`: the server's command line: `reset-two-factor`, `reset-password`, labelled backups, schema versions, `restore --reset` of a database a newer version had upgraded, cloud commands without settings | 5 passed |
| `imports.test.ts`: XXE, SSRF, Excel/CSV/XLS/XML imports, staged products, images, feeds (H, L) | 16 passed |
| `storefront.test.ts`: the new storefront's data: the Appearance settings (colours, links and themes checked, CSS and look-alike sites refused), logo and home picture (sizes, rotation, trimming, refused files), sale lists, categories, shipping and payment, cart lines, text colour on the brand colour | 35 passed |
| `storefront-i18n.test.ts`: every Greek text of the storefront has its English one, with the same placeholders | 4 passed |
| `merchant-feeds.test.ts`: Skroutz and Google Shopping files | 12 passed |
| `tracking.test.ts`: courier tracking links | 4 passed |
| `accounting.test.ts`: receipt or invoice at checkout, the accountant's Excel file | 8 passed |
| `privacy.test.ts`: a customer's data download and account deletion (GDPR) | 6 passed |
| `thumbnails.test.ts`: smaller WebP copies of product images, served by width | 9 passed |
| `web.test.ts`: robots, sitemap, server-rendered SEO, the shop's colour and light/dark choice from the first paint | 4 passed |
| **Shop total** | **787 / 787** on PostgreSQL 16. **786 / 786** on the built-in database, where the one cross-engine test needs a server and is skipped. 149 more than in 1.6.1. |
| `server/tests/*`: the warehouse, including the outbox, the e-shop connection, the route matrix (every route as every role), two-step sign-in, cloud copies and the Greek translations | 513 passed and 1 skipped on each database: each run skips the one test that is only for the other database |
| `npm run e2e`: every browser test (two PCs, every form, invoices, imports, every screen, a warehouse day, two-step sign-in, the e-shop) | 50 / 50 passed |
| `deploy/test/shop-lifecycle.sh`: the e-shop server's whole life in Docker (see below), with cloud copies | 73 / 73 checks passed |
| `deploy/test/shop-docker.sh`: the shop in Docker (see below), with the OWASP ZAP scan | passed; ZAP: 0 failures, 59 checks passed |
| Typecheck: server, client, shop, shop-web | passed |

The e-mail tests use a small local mail server (`shop/tests/fakeSmtp.ts`). It accepts or
refuses sign-ins, recipients and messages on demand, and can be stopped to imitate an outage.

## Browser test, step by step (`e2e/shop.e2e.mjs`)

1. **Warehouse.** A product is created through its API: `E2E 100`, barcode `0012345678905`,
   3 pieces, 59.90.
2. **Connecting, from the screens:**
   - shop admin, *Warehouse sync → New key*: the three values are read from the dialog;
   - warehouse, *Settings → E-shop*: they are typed in, *Check connection*, *Connect*;
   - the card shows "Connected".
3. **Shop admin** (desktop):
   - the product arrives;
   - a title and short description are written, a PNG image is uploaded, the product is
     published;
   - a shipping method is created (3,50 €, free over 50 €, cash-on-delivery fee 2 €);
   - the store name, e-mail and public address are set, and the store is opened.
4. **E-mail:**
   - the mail server is entered with a wrong password, and is refused with the Greek
     explanation;
   - with the right one it is checked and saved;
   - a test message arrives at the local mail server.
5. **Backups:** one is made now, listed, and downloaded (`eshop_…_manual.jsonl.gz`).
6. **Import center:**
   - a Greek CSV is previewed (1 change, 1 new for the warehouse) and applied;
   - the new product is listed for the warehouse with the Excel download.
7. **Storefront** (phone viewport):
   - the product page has server-rendered Product structured data (59.90, InStock), and no
     purchase price;
   - 2 pieces go into the cart (119,80 €);
   - checkout with cash on delivery shows 121,80 €, and the order is placed;
   - a wrong sign-in shows "Λάθος e-mail ή κωδικός." (Greek error messages).
8. **Order e-mail:**
   - "Λάβαμε την παραγγελία σας …" reaches the customer, from the store's name;
   - its link opens the order (121,80 €).
9. **Warehouse.** It made the dispatch document by itself: stock 3 → 1.
10. **Admin, shipping:**
    - the order shows "Βγήκε από την αποθήκη" and is shipped with ACS-998877;
    - the shipping e-mail carries the tracking number;
    - *Notifications & e-mail* lists every message as sent;
    - the customer's order page shows the tracking number.

Measured in an earlier manual run with separate processes: a stock change reached the shop
database in 544–651 ms.

## Docker test, step by step (`deploy/test/shop-docker.sh`)

1. The image is built, and the shop starts with its own PostgreSQL 18. The database port is
   not published.
2. Health, the admin and the storefront answer.
3. Signing in with the administrator from `shop/.env`.
4. Backups:
   - one from the admin and one from the command line;
   - the download is a gzip file.
5. Restore:
   - a setting is changed, then the backup is restored from the command line;
   - the old session no longer works, and the setting is back;
   - a backup of the data before the restore exists;
   - a bad file is refused.
6. The containers are recreated: the data and the backups are still there.
7. HTTPS with Caddy:
   - the shop answers over HTTPS with HSTS, and plain HTTP is redirected (308);
   - the session cookie is `Secure` and `HttpOnly`.
8. With `ZAP=1` (as in CI): an OWASP ZAP baseline scan of the running shop. Any failure fails
   the test. Result: 0 failures, 59 checks passed, 3 informational warnings (a comment in the
   bundled JavaScript, inline styles allowed by the CSP, "modern web application").

## Server life cycle, step by step (`deploy/test/shop-lifecycle.sh`)

A local web server plays GitHub Releases. Three versions are made from this checkout:
- this code;
- the same code, as the next version;
- a broken version: it upgrades the database, then crashes on every start.

Everything runs for real in Docker, with HTTPS from Caddy's local certificate.
1. **Installation** with `install-shop.sh`, with no questions asked:
   - the domain is given as `https://shop.test.local/` and cleaned up;
   - the storefront answers over HTTPS with HSTS, `nosniff` and no `Server` header;
   - plain HTTP is redirected (308), and `www.` is sent to the main address with the path kept
     (301).
2. **Secrets and the database:**
   - the administrator signs in with the installer's password;
   - that password is then gone from `.env` and from the running container;
   - `.env` is readable by root only, with a generated database password, JWT secret and
     secrets key;
   - the database port is not published, and its files are in `postgres/`.
3. **Automatic update** (`eshop update --auto`):
   - a backup is taken first, and the data is kept;
   - the administrator stays signed in;
   - the next check finds nothing newer.
4. **Watchdog:** a stopped shop is started again, except after `eshop stop`.
5. **Repair:** running the installer again keeps the data and the JWT secret, so nobody is
   signed out.
6. **Broken update.** Within 3 minutes, without help:
   - the previous version is back;
   - the copy taken before the update is restored, and the schema is the old one again;
   - the upgraded database is kept as a copy;
   - the broken version is skipped by the nightly updates;
   - `eshop rollback` would still go to the version before.
7. **Backups:**
   - `eshop backup`, then `eshop restore` of an older copy: everyone is signed out, the later
     data is gone, and the data before the restore is kept as a copy;
   - a file that is not a backup, or a damaged one, is refused, and the shop goes on with its
     data.
8. **Password reset:**
   - `eshop reset-password` prints a temporary password, and the old one stops working;
   - the temporary one must be changed at the next sign-in;
   - an unknown e-mail is refused, and `eshop reset-two-factor` reaches the shop.
9. **Cloud storage** (an S3-compatible server, VersityGW):
   - the connection test passes;
   - a backup goes up encrypted with a passphrase;
   - the admin and `eshop status` show it.
10. **A new server**, installed with the old server's secrets key, restores the newest cloud
    copy with `eshop offsite-restore`. The old administrator signs in, and every brand is there.
11. **Manual rollback** (`eshop rollback`): the previous version runs with the data intact, and
    the update history has every step.

## Load: many shoppers at once (`e2e/load.mts`)

**Setup:** the built shop in production mode on PostgreSQL 16, 5,000 products, on one machine
with 4 cores. The load generator, the shop and PostgreSQL share those cores. Every shopper has
its own address (X-Forwarded-For, as behind Caddy) and cookies, so the per-address limits apply
as for real people. Each shopper loops for 60 seconds with a pause of 50-200 ms between steps:
- the catalog list;
- a search, 40% of the time;
- a product page;
- adding to the cart and viewing it, half the time;
- checking out with cash on delivery, 15% of the time.

**Found and fixed:** a search took 221 ms on its own, because the code and title were folded
for every product on every search. Under load, searches held the database connections and
everything waited behind them. The folded code and title are now stored (migration 11).

| 100 shoppers, 60 s | Before the fix | After |
|---|---:|---:|
| A search on its own | 221 ms | 15 ms |
| Requests per second | 162 | 358 |
| Orders placed | 347 | 812 |
| List p50 / p95 | 266 / 834 ms | 127 / 213 ms |
| Search p50 / p95 | 302 / 1,517 ms | 120 / 206 ms |
| Product page p50 / p95 | 305 / 1,198 ms | 155 / 253 ms |
| Cart p50 / p95 | 560 / 1,832 ms | 237 / 477 ms |
| Checkout p50 / p95 | 187 / 354 ms | 137 / 208 ms |
| Errors | 0 | 0 |
| Server memory (most) | 252 MB | 251 MB |

After the fix, the shop's process is idle about half the time: the 4 shared cores are the
limit. A pool of 20 database connections instead of 10 gave 5% more (375 per second): reads were
faster, writes slower. The default stays 10.

**The last units, at the same moment:** 40 shoppers buy one of a product with 10 left. Result:
exactly 10 orders, and 30 shoppers told the stock ran out. Stock 10, reserved 10. This was
checked in every run.

## Performance: 50,000 products

**Setup:** PostgreSQL 16 server on the same machine (4 cores, 15 GB RAM). The products were
sent through the signed warehouse API, 1,000 per request. Each figure is the average of 5
requests after a warm-up, through the full HTTP stack in-process.

| Measurement | Before | After the fixes |
|---|---|---|
| First synchronization of 50,000 new products | 486 s (9.7 ms/product) | **123 s (2.5 ms/product)** |
| 1,000 existing products updated (stock + price) | 2.6 s | **2.2 s** |
| Store list, page 1 (newest) | 53 ms | **36 ms** |
| Store search, a word matching 12,500 products ("καφε") | 2,171 ms | **390 ms** |
| Store search, exact SKU | 978 ms | **6 ms** |
| Price filter + price sort, page 50 | 120 ms | **39 ms** |
| Product page | 4 ms | 4 ms |
| Admin list (needs review) | 5 ms | 4 ms |
| sitemap.xml (50,000 URLs) | 164 ms | 141 ms |

Fixes (migration 4 and `lib/catalog.ts`):
- a trigram index for text search;
- the warehouse parent id stored on each size (it was found by reading the event history,
  which grew with every product);
- the store list sorts and cuts the page before computing availability with sizes.

Backups are written and read one row at a time, so their size is not limited by memory. Their
speed at 50,000 products was not measured.

## Not tested
- Real Stripe (test-mode keys): BLOCKED on the owner's account. The integration is tested
  against an imitation of Stripe's API (sessions, signed webhooks, refunds).
- Delivery to real mailboxes, and TLS/STARTTLS to a real mail server: these need the owner's
  e-mail account. The SMTP client is tested against a local mail server without encryption
  (sign-in, refusals, outages).
- A public deployment with a real domain and a Let's Encrypt certificate. HTTPS is tested with
  Caddy's local certificates (`tls internal`). `install-shop.sh` ran here and on CI's Ubuntu
  machines (Docker already installed, operating system set-up skipped), not on a fresh VPS.
- Real cloud storage providers (Backblaze B2, Cloudflare R2, AWS S3, Wasabi). The copies are
  tested against an S3-compatible server (VersityGW) with the same signed requests.
- The arm64 image is built and checked (sharp loads under emulation) by the release workflow;
  the life cycle test runs on x86_64.
- Load at 100,000 products (50,000 measured above). The concurrent-shopper load test ran with
  5,000 products on one 4-core machine, with the load generator on the same machine. A server
  of its own would give higher numbers.
