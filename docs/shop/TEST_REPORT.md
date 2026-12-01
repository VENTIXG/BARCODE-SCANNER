# E-shop test report

**Date:** 2026-12-01.

**Environment:**
- Linux container, Node 22.23.
- Built-in PostgreSQL (PGlite 0.5.8) and a PostgreSQL 16.15 server.
- Every number below comes from a run in this environment. Nothing is estimated.

## Automated tests

| Suite | Where | Result |
|---|---|---|
| Shop receiver: auth, versions, duplicates, ownership, held lists, roles, settings | `shop/tests/sync.test.ts` | 20/20 passed (built-in DB and PostgreSQL 16) |
| End to end, real warehouse server → real shop server over HTTP | `shop/tests/warehouse-e2e.test.ts` | 14/14 passed (shop on disk and on PostgreSQL 16) |
| Warehouse outbox: triggers, versions, restore, backoff, signature | `server/tests/shop-outbox.test.ts` | 11/11 passed (built-in DB and PostgreSQL 16) |
| Every earlier warehouse test (regressions) | `server/tests/*` | 250 passed, 6 skipped (S3 tests; they run in CI) |
| Typecheck (server, client, shop) | `npm run typecheck` | passed |

## Acceptance tests (end to end)

Every change was made through the warehouse's own API, and the warehouse's sender delivered
it. Results were checked in the shop's admin and public APIs.

| Test | Result | Evidence |
|---|---|---|
| A | PASS | `ABC 123` / `0012345678905` / 15 / 12.5000 / 19.90 arrived exactly; draft by default; published, it is public without the purchase price |
| B | PASS | 15 → 8 physical. With 2 reserved, available is 6 (reservations set directly, because orders do not exist yet) |
| C | PASS | 0: shown as unavailable; with "hide": not listed |
| D | PASS | 20: available again |
| E | PASS | 19.90 → 24.90; price history `19.90>24.90`. An override wins until removed |
| F | PASS | Inactive: hidden; active again: back. Deleted: archived, movement history kept |
| G | PASS | Three-row five-column import (decimal comma, Greek SKU, empty selling price): exact values in the shop |
| I | PASS | The same event resent: `duplicate`, stock changed once. Full re-send: no new movements |
| J | PASS | Shop stopped: the change queued with a retry time; two changes coalesced; shop back: delivered, stock correct |
| L | PASS | Empty full list: held, nothing archived. List missing too many: held until applied by an admin. XML feeds: not built |
| M | PASS | Shop database closed and reopened: products, versions, events identical; keeps receiving |
| N | PASS | No session: 401. Read-only role: no edits, no purchase prices. No CSRF header: 403. 5 wrong passwords: locked |
| P | PASS | Title, texts, SEO, category, brand, image, slug and publication unchanged after warehouse name, price and stock changes |
| H, K, O | NOT STARTED | XML feeds, orders and checkout are later phases |

## Manual run with real processes

The warehouse server (`server/src/index.ts`) and the shop server (`shop/src/index.ts`, on
PostgreSQL 16) were started as separate processes, the way they run in production:

- A product created through the warehouse API appeared in the shop database automatically
  (no manual trigger), with SKU spaces, barcode zeros, 15 units, 12.5000 and 19.90.
- Three stock counts reached the shop database after **651 ms, 544 ms and 625 ms**. This
  includes the sender's 0.5 s wait, which batches bursts of changes. Measured on one machine,
  without network distance.

## Not tested

- Docker images: the container has no Docker daemon.
  - The warehouse image is built by CI. Its Dockerfile gained one line, `COPY shop/package.json`.
  - The shop image has not been built yet.
- Load: the shop has not been load-tested with 10k–100k products yet.
- The warehouse desktop app with a shop connection: not run. It reads the same environment
  variables.
