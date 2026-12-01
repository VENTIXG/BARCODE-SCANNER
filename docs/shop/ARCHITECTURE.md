# E-shop: architecture

Status and what is still missing: [CHECKLIST.md](CHECKLIST.md). Integration contract:
[WAREHOUSE_INTEGRATION.md](WAREHOUSE_INTEGRATION.md).

## Components

```
 Warehouse IMS (server/, existing)            E-shop backend (shop/, new)
 ┌──────────────────────────────┐   HTTPS    ┌──────────────────────────────────┐
 │ screens, scanner, imports,   │  signed    │ /api/v1/integrations/warehouse   │
 │ invoices, documents ...      │  events    │   verify, dedupe, version, apply │
 │        │ (same transaction)  │ ─────────▶ │ /api/admin   staff (JWT cookie)  │
 │ triggers → shop_sync_outbox  │            │ /api/v1/store  public, read-only │
 │ lib/shopSync.ts sender       │            │ /media/:id    product images     │
 │ (retries, backoff)           │            │ PostgreSQL (own database)        │
 └──────────────────────────────┘            └──────────────────────────────────┘
                                                        ▲
                                     storefront (any design; reads /api/v1/store)
```

* **Warehouse IMS** stays the authority for physical stock, codes and prices. Its behavior is
  unchanged; it gained an outbox (migration 103), a sender and an admin endpoint
  (`/api/shop-sync`).
* **E-shop backend** (`shop/`): a separate service with its **own** PostgreSQL. The
  warehouse database is never exposed to the internet. The warehouse runs on office PCs (the
  Windows app) or a private server, and is often behind NAT, so the warehouse **pushes** to
  the shop. The shop never reaches into the warehouse.
* **Storefront**: not built yet. It will only use `/api/v1/store`, so it can be designed or
  replaced without touching the backend.

## Decisions

| Decision | Why |
|---|---|
| Express 5 + TypeScript + PostgreSQL (the warehouse's stack), not Next.js/NestJS/Prisma for the backend | One stack to maintain, and the warehouse's proven SQL layer (`db/sql.ts`, transactions, PGlite for tests) is reused. The specification allows this when it interoperates better. A Next.js storefront can still sit on top of the store API. |
| Separate service and database (a modular monolith inside `shop/`) | The shop is public; the warehouse is not. A shop outage never affects the warehouse, and the reverse. |
| Transactional outbox **filled by database triggers** | Every write path (form, scanner, Excel import, invoice, document, reversal, restore, CLI) is covered without changing it. The change and its outbox row commit together, so nothing is lost and nothing is sent for a rolled-back change. |
| **State-based** events (the product's current state, not deltas) | Sending a state twice changes nothing (idempotent by nature). A lost or reordered message is corrected by the next one. |
| One outbox row per product, version from a sequence | Bursts collapse into one delivery. The table never grows beyond the number of products, even when no shop is connected. Versions only grow, so the shop ignores late, older states. |
| Versions start at the database's creation time in µs | A rebuilt or restored warehouse database continues **above** the versions the shop already saw. |
| No Redis/BullMQ (yet) | The outbox table **is** the durable queue (retries, backoff, failure list). Redis becomes worthwhile for shop-side jobs (e-mail, images, XML feeds). |
| Money: `NUMERIC` in the database, decimal strings on the wire, integer cents in code | No floating-point arithmetic on amounts (`shop/src/lib/money.ts`). The warehouse's double-precision prices are rounded to 4 (purchase) and 2 (selling) decimals at the boundary. |
| Products are archived, never deleted | Orders and history must keep pointing at them. |

## Field ownership (deterministic, no last-write-wins)

| Field | Owner | Written by |
|---|---|---|
| external id, SKU, barcode, warehouse name and description, warehouse category and supplier, unit, size | Warehouse | sync only |
| warehouse status (ACTIVE / INACTIVE / DELETED) | Warehouse | sync only |
| purchase price, warehouse selling price | Warehouse | sync only |
| physical stock | Warehouse | sync only (one inventory movement per change) |
| reserved stock | Shop | orders (not built yet) |
| title, slug, short and full description, SEO title and description | Shop | admin only |
| brand, shop category, images, alt texts | Shop | admin only |
| publication (DRAFT / PUBLISHED / ARCHIVED) | Shop | admin, plus the warehouse's delete and restore |
| price override, discount price, tax class | Shop | admin only |

* **Effective price** = price override, else the warehouse selling price. Purchase prices are
  never sent by the store API.
* **Public visibility**: published, warehouse status ACTIVE, price above 0, not a size row,
  and (available > 0, or the out-of-stock setting is "show").
* **Warehouse INACTIVE**: hidden from the public. The shop's publication status is not
  touched, so the product comes back when it is reactivated.
* **Warehouse delete**: archived (`archived_by_warehouse`). If the product reappears (a
  restore, an undo), it returns to the status it had. An archive done by staff is never undone
  by the warehouse.
* **Sizes (variants)**: a warehouse size is its own product (SKU, barcode, price, stock) with
  `parent_id`. A product with sizes is available through its sizes only; its own stock row is
  not added, so nothing is counted twice. Sizes follow the parent's publication.

## Availability

`available = max(0, physical − reserved − stock buffer)`, with the buffer from the settings.
The admin shows physical, reserved and available. The store shows available only.

## Database (shop)

`shop/src/db/migrations.ts` (migration 1):

* users, settings, audit_logs;
* brands, categories (tree);
* products, inventory, inventory_movements, price_history, product_images;
* sync_events, sync_requests (replay protection), held_snapshots.

Orders, carts, customers, payments, shipping and the remaining tables are added in their phase
(see the checklist). Each table comes with migrations and tests; no tables are created ahead of
their code.

## Warehouse changes (server/)

* Migration 103 `shop_sync_outbox`:
  * the sequence, `shop_sync_outbox` and `shop_sync_state`;
  * triggers on products, inventory and category/supplier renames;
  * a TRUNCATE trigger: a backup restore makes the shop receive the full product list;
  * every existing product is queued for the first connection.
* `server/src/lib/shopSync.ts`: the sender.
  * It runs inside the server process, about 0.5 s after a change, and every 15 s.
  * It signs each request, and retries with backoff from 5 s up to 1 h.
  * It deletes a row only when the shop confirmed that exact version.
* `server/src/routes/shopSync.ts`: `/api/shop-sync`, for administrators.
  * `GET`: status.
  * `POST /sync`: send now.
  * `POST /retry`: retry the failures now.
  * `POST /full-sync`: everything again, plus the full product list.
* Configuration: `SHOP_SYNC_URL`, `SHOP_SYNC_KEY_ID`, `SHOP_SYNC_SECRET`. Without them nothing
  is sent and the warehouse works as before.
