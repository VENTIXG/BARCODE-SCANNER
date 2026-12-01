# Warehouse → e-shop integration (API v1)

The warehouse application already implements the client (`server/src/lib/shopSync.ts`). This
document is the contract, also for any other system that should feed the shop.

## Connecting the two

From the two screens (no files to edit, no restart):

1. **Shop admin → Warehouse sync → New key.** It shows the shop's address, a key id and a
   secret. The secret is shown only this once and stored encrypted.
2. **Warehouse app → Settings → E-shop.** Paste the three values, press **Check
   connection**, then **Connect**.
   - The check signs a real request to the shop.
   - Wrong values are explained: unknown or revoked key, wrong secret, clock difference,
     no shop at that address.

Every product is sent at once, then every change within about a second. The same card shows
the queue, failures and the last delivery. It also has *Send now*, *Retry failed* and *Send
everything again*.

To rotate a key: make a new key, enter it in the warehouse, then revoke the old one in the
shop. A revoked key is refused at once.

The environment can be used instead (for automated installations); it then wins over the
screens:
* Shop: `WAREHOUSE_KEYS=<id>:<secret>[,<id2>:<secret2>]`. `npm run create-admin -w shop -- key`
  prints a pair.
* Warehouse: `SHOP_SYNC_URL`, `SHOP_SYNC_KEY_ID`, `SHOP_SYNC_SECRET`.

Checking from scripts: `GET /api/shop-sync` on the warehouse (administrators), and the
shop admin's `GET /api/admin/integration`.

**HTTPS** is required. The warehouse refuses `http://` except to the same computer, or with
`SHOP_SYNC_ALLOW_HTTP=true` on a private network.

## Authentication (every request)

| Header | Value |
|---|---|
| `X-Warehouse-Key-Id` | key id |
| `X-Warehouse-Timestamp` | Unix seconds; refused if more than 300 s from the shop's clock |
| `X-Warehouse-Request-Id` | unique per request (8–100 chars `A-Za-z0-9._:-`); a second use is refused (`409 REPLAY`) |
| `X-Warehouse-Signature` | `v1=` + hex HMAC-SHA256(secret, `timestamp + "." + requestId + "." + rawBody`) |

Errors are `401` with code `BAD_KEY`, `BAD_TIMESTAMP`, `BAD_REQUEST_ID` or `BAD_SIGNATURE`,
and `409 REPLAY`. Rate limit: 600 requests per minute.

```js
// Minimal client (Node 22)
import crypto from 'node:crypto';
const body = JSON.stringify({ events });
const ts = String(Math.floor(Date.now() / 1000));
const rid = crypto.randomUUID();
const sig = 'v1=' + crypto.createHmac('sha256', SECRET).update(`${ts}.${rid}.${body}`).digest('hex');
await fetch(`${SHOP}/api/v1/integrations/warehouse/events`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-warehouse-key-id': KEY_ID,
             'x-warehouse-timestamp': ts, 'x-warehouse-request-id': rid, 'x-warehouse-signature': sig },
  body,
});
```

## Endpoints (`/api/v1/integrations/warehouse`)

| Method and path | Body | Notes |
|---|---|---|
| `POST /events` | `{ events: Event[] }` (1–1000) | Main entry. Events are applied in order, each in its own transaction. |
| `POST /bulk-sync` | same | Alias of `/events`. |
| `POST /products` | Event without `type` → `product.updated` | |
| `PATCH /products/:externalId` | `{ id, version, product }` | |
| `DELETE /products/:externalId` | `{ id, version }` | Body required (event id and version) → `product.archived`. |
| `POST /inventory` | `{ id, version, externalId, quantity }` | → `inventory.updated` |
| `POST /reconcile` | `{ id, version, externalIds }` | → `catalog.snapshot` |
| `GET /status` | | Last event, product counts, held snapshots. |
| `GET /sync-history?limit=` | | Latest events with their result. |

**Answer**: `200` with `{ results: [{ id, status, message? }], summary }`.

| status | meaning | sender should |
|---|---|---|
| `applied` | changed the shop | done |
| `duplicate` | this event id was already applied | done |
| `stale` | version not newer than the product's; ignored | done |
| `held` | a full list that would archive too much; waits for an administrator | done |
| `rejected` | invalid or not processable (`message` says why); not remembered | fix and resend (the same id is accepted again) |

## Events

Common fields:

* `id`: unique; the warehouse uses `wh-<version>`.
* `type`.
* `version`: a decimal string of up to 20 digits, growing for each product.
* `occurredAt`: optional.

**`product.updated`**, also `product.created` and `product.restored`: the full current state.
The shop creates the product if it does not exist. Example in `examples/events.json`.

```json
{ "id": "wh-1796080000000001", "type": "product.updated", "version": "1796080000000001",
  "product": { "externalId": "42", "parentExternalId": null, "sku": "ABC 123", "barcode": "0012345678905",
    "name": "Premium Product Black", "description": null, "category": "Ρούχα", "supplier": "BRANDBQ",
    "unit": "pcs", "size": null, "status": "ACTIVE",
    "purchasePrice": "12.5000", "sellingPrice": "19.90", "quantity": 15 } }
```

Product field rules:

* `sku` is kept exactly, spaces included.
* `barcode` is a string, so leading zeros are kept.
* Amounts are decimal strings: `12.50`, never `12,50` and never a JSON number.
* `sellingPrice: null` means no price; the product cannot be published.

**`product.archived`**: `{ externalId }`. The product leaves the public site; its history is
kept.

**`inventory.updated`** (also `inventory.adjusted`): `{ externalId, quantity }`. Absolute
physical stock, never a delta, so a repeat is harmless.

**`price.updated`**: `{ externalId, sellingPrice, purchasePrice? }`.

**`catalog.snapshot`**: `{ externalIds: [...] }`, every product that exists in the warehouse.
Products the shop has from the warehouse that are missing from the list are archived, under
these safety rules:

* An empty list is never applied automatically.
* If more than `snapshotMaxArchivePercent` (default 10%) of the catalog would be archived, the
  list is **held** until an administrator applies or discards it.
* Only products whose version is older than the list are considered.

## Delivery guarantees (warehouse side)

* **Durable queue.** A change and its outbox row are committed in one transaction. A crash,
  closed program, or shop outage loses nothing.
* **Retries.** On a network error or a non-200 answer, the sender waits 5 s, then 10 s,
  20 s … up to 1 h. Rows are never dropped. Failures are listed in `GET /api/shop-sync`.
  `POST /api/shop-sync/retry` tries again at once.
* **Coalescing.** Several changes to one product while the shop is offline become one
  delivery of the newest state.
* **No lost updates.** A row is removed only if its version is the one the shop confirmed, so
  a change made during the request is sent next.
* **Restore or full comparison.**
  * `POST /api/shop-sync/full-sync`, or restoring a backup, sends every product and then the
    full list.
  * Unchanged states create no stock movements in the shop.
* **Latency.** About 0.5–0.7 s from the change to the shop's database. This was measured on
  one machine (see the test report). The shop is not reached instantly if it is offline;
  changes queue until it is back.
