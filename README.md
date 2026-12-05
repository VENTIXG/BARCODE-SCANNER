# Warehouse IMS — Inventory Management System

A complete warehouse / inventory management application with barcode scanning,
Excel import/export and a full, immutable audit trail of every stock movement.

- **Backend:** Node.js 22, Express 5, PostgreSQL (servers: PostgreSQL 14+ via `DATABASE_URL`; Windows app, development
  and tests: the built-in PGlite, PostgreSQL 18 in WebAssembly), Zod validation
- **Frontend:** React 19, Vite, Tailwind CSS 4, TanStack Query, Recharts, SheetJS
- **Auth:** bcrypt-hashed passwords, JWT in an `httpOnly` / `SameSite=Strict` cookie, role-based permissions
- **UI language:** Greek (default) and English, light / dark theme, desktop-first but usable on tablets and phones

---

## Quick start (development)

```bash
npm install          # installs server + client (npm workspaces)
npm run seed         # optional: demo data (78 products, 12 months of movements)
npm run dev          # API on :4000, web app on http://localhost:5173
```

Demo accounts created by `npm run seed`:

| User         | Password       | Role            |
|--------------|----------------|-----------------|
| `admin`      | `admin123`     | ADMIN           |
| `manager`    | `manager123`   | MANAGER         |
| `warehouse1` | `warehouse123` | WAREHOUSE USER  |
| `warehouse2` | `warehouse123` | WAREHOUSE USER  |

Without the seed, an empty database is created on first start with a single
`admin` user (password from `ADMIN_PASSWORD`, default `admin123`). With the built-in default the
first sign-in opens only the screen to choose a new password; nothing else works until then.

`npm run seed -- --reset` deletes the database and recreates the demo data.

## Many PCs: your own server and domain (recommended)

One server in the cloud (any VPS with Ubuntu/Debian, x86_64 or arm64), your own address with
HTTPS, every PC and tablet on the same data, live. Installed with one command:

```bash
curl -fsSL https://github.com/ventixg/barcode-scanner/releases/latest/download/install.sh | sudo bash
```

It runs by itself afterwards: daily backups (optionally also to S3-compatible cloud storage:
Backblaze B2, Cloudflare R2, AWS S3, Wasabi…), automatic updates every night with a backup first and
an automatic rollback if the new version does not start, a watchdog every 5 minutes, automatic HTTPS
certificates and OS security updates. Step-by-step guide (Greek): **[deploy/DEPLOY.md](deploy/DEPLOY.md)**.

PCs open the address in Chrome/Edge (installable as an app) or use the Windows app below.

## Windows app

**Download:** https://github.com/ventixg/barcode-scanner/releases/latest/download/Warehouse-IMS-Setup.exe
(permanent link to the latest version, no GitHub account needed).

On first start it asks how this PC works:

- **Company server**: type the server address; the app opens it in its own window (many PCs, one database).
- **This PC only**: a built-in server with this PC's own database, no server needed (one workstation).
  Copies made with version 1.x keep their data and start in this mode without asking.

Change it later from the *Σύνδεση* menu. The app **updates itself**: it checks every 4 hours, downloads a
new version in the background and installs it on the next restart (or at once, if the user agrees); in
this-PC-only mode it backs up the database first.

The installer is not code-signed, so Windows SmartScreen may say *"Windows protected your PC"*:
click **More info → Run anyway**. First sign-in in this-PC-only mode: `admin` / `admin123` (you are
asked to change it).

| What (this-PC-only mode) | Where |
|---|---|
| Program | `%LOCALAPPDATA%\Programs\Warehouse IMS` (or the folder chosen during setup) |
| Database, photos | `%APPDATA%\Warehouse IMS\data` (*File → Open data folder*) |
| Backups | `%APPDATA%\Warehouse IMS\data\backups`, or the folder set in *Settings → Backups* (a OneDrive/Google Drive folder gives a cloud copy) |
| Log file | `%APPDATA%\Warehouse IMS\logs\main.log` (*File → Open log file*) |

Uninstalling or updating keeps the data folder. Moving this PC's data to a server:
*Settings → Backups → Download* here, *Restore from file…* on the server.

Build it yourself: `npm install`, then `npm run desktop:win` → `desktop/release/` (works on Linux/macOS
without Wine, see `desktop/scripts/build-win.cjs`). Try it without an installer: `npm run desktop`.

## Releases

`npm run version:patch` (or `version:minor`), commit, push to the default branch. The *Release*
workflow runs every test, builds the server images (x86_64, arm64), the Windows installer with its
update file (`latest.yml`), checks on a real Windows machine that an installed older copy updates itself,
and publishes the GitHub Release `v<version>`. Servers and Windows apps pick it up by themselves.
Pushes without a new version build and test everything without publishing (files under the run's *Artifacts*).

## Tests

```bash
npm test                       # unit / API tests (built-in PostgreSQL, real HTTP); with S3_TEST_ENDPOINT also cloud backups
TEST_DATABASE_URL=postgres://postgres:pw@localhost:5432/postgres npm test   # the same on a PostgreSQL server (a database per test file)
npm run typecheck
npm run build && npm run e2e   # browsers: two PCs on one server (live updates, reconnect), typing in every form,
                               # supplier invoices, Excel import, every screen for every role on desktop and phone,
                               # a whole warehouse day (create, edit, count, Excel, invoice, export, compare),
                               # two-step sign-in (set-up, codes, recovery codes, required for a role, reset)
npm run stage --prefix desktop && npm run e2e:desktop   # the Electron app: start screen, server/offline/local modes
npm run test:server-lifecycle  # Docker: install.sh, update, broken update with automatic rollback, backup/restore,
                               # update of a 1.2.0 server (SQLite) to this version and back
npm run shop:demo              # the e-shop on this computer, filled with a sample fashion shop (after npm run shop:build)
npm run test:shop-lifecycle    # e-shop server in Docker: install-shop.sh, update, broken update with automatic
                               # rollback, backup/restore, password reset; SHOP_TEST_S3=1: cloud copies, new server
deploy/test/shop-docker.sh     # the e-shop in Docker: PostgreSQL, backups and restore, HTTPS (Caddy);
                               # ZAP=1 also scans it with OWASP ZAP (any failure fails)
npx tsx e2e/perf.mts 10000     # performance: 10,000-product import/export, search, scans, a crash during an import
npm run shop:build && TEST_DATABASE_URL=postgres://... npx tsx e2e/load.mts 100 60 5000
                               # e-shop load: 100 shoppers for 60 s (browse, search, cart, checkout), the last units
```

CI runs all of them (`.github/workflows/ci.yml`); the Windows auto-update test runs in `release.yml`.

---

## Features

| Area | What it does |
|---|---|
| **Dashboard** | Total products, stock units, inventory value, low / out of stock, today's stock in/out, transactions today; charts for Stock IN vs OUT per month, movements of the last 30 days, inventory value trend, products by category; recent transactions and low-stock alerts. |
| **Products** | Barcode/EAN/UPC, SKU, name, description, category, supplier, unit, stock, minimum stock, location, purchase price and an optional selling price (empty = not set), photo, status, created/updated dates. Server-side paging, sorting and filtering (category, supplier, zone, location, stock level, status). SKUs and names may contain spaces and are stored exactly as typed; two SKUs that differ only in spacing or letter case count as the same SKU (refused as a duplicate), and lookups, scans and searches ignore spacing. A duplicate barcode needs explicit confirmation (e.g. variants sharing an EAN), and scanning it then asks which product is meant. |
| **Product page** | All details, stock KPIs, stock-level chart and the complete chronological **stock history** (previous qty, change, new qty, user, reference, notes). |
| **Barcode scanner** | STOCK IN / STOCK OUT / LOOKUP modes; *1 per scan*, *fixed quantity* or *ask quantity*; continuous scanning of different products; the input keeps focus automatically; big product card (photo, name, SKU, barcode, stock, location); session log with **Undo** (30 min); sound feedback; "create product with this barcode" for unknown codes. |
| **Stock In (goods receipt)** | Receipt number, date, supplier, invoice/delivery note, comments, user; scan/type/search products into lines (re-scanning increases the qty); unit costs, optional purchase-price update; **Confirm Receipt** posts every line in one DB transaction. Drafts survive a page reload. |
| **Supplier invoices** | *Stock In → From supplier invoice*: upload the invoice (PDF with text, `.xlsx`, `.xls`, `.csv`). The first invoice of a supplier: confirm which column is the description, supplier code, barcode, quantity, unit price, net line value (suggested from the invoice's own titles); the layout is saved per supplier and later invoices are read by themselves. Descriptions are kept exactly as printed. Lines are matched by barcode, code, a description/code confirmed before for that supplier, or the same description (case, accents, spacing ignored); only such reliable matches are pre-selected — similar descriptions, spacing-only differences and another supplier's product with the same code wait for a decision (choose, create new named as on the invoice, or skip). Greek number format (`1.200,50`) and discounts (net value / quantity) are handled. Posted as a goods receipt with the invoice number; the invoice text stays on every receipt line; the same invoice (same number from the supplier, or the same file) is not received twice without an explicit confirmation. |
| **Stock Out (dispatch)** | Dispatch number, customer/recipient, reference, date, comments, user; live "available / remaining" per line with clear warnings; **Confirm Dispatch** is all-or-nothing and never allows negative stock (unless an admin explicitly enables it in Settings). |
| **Documents** | History, printable receipt/dispatch notes, cancellation by managers (posts reversal transactions — nothing is deleted). |
| **Inventory** | Stock by location with zone/location filters; **Inventory adjustment** (physical count → difference is posted as `ADJUSTMENT_PLUS/MINUS` with a reason), manual +/−, customer returns (`RETURN_IN`) and returns to supplier (`RETURN_OUT`); **stock count** mode (scan products, type counted quantities, post all differences); warehouse **locations** management (`A-01-03` = Zone-Rack-Shelf). |
| **Low stock** | `stock ≤ minimum` → **LOW STOCK**, `stock = 0` → **OUT OF STOCK**, with badges everywhere; dedicated page with shortage and suggested order quantity; "Receive selected" pre-fills a goods receipt. |
| **Transactions** | Filterable ledger (date range, type, user, product/reference) with Excel export and reversal for managers. |
| **Excel import** | Standard file: **A SKU · B Barcode Number · C Quantity · D Purchase Price · E Selling Price** (with or without a header row; column A may hold the SKU or the product description; SKUs and barcodes as text, leading zeros and spaces kept; an empty selling price stays empty). Older layouts with more columns still work. `.xlsx`, `.xls`, `.csv`; automatic column detection (English and Greek headers) with manual mapping; server-side validation (required fields, numbers incl. decimal comma, duplicates inside the file and against the database, barcode conflicts); preview with per-row errors/warnings and, for existing products, the stock and prices now next to the file's values; import only valid rows; existing products are updated by default (**Update existing / Skip / Ask me**, per row) and empty cells never wipe stored values; the quantity of an existing product is never ignored silently: the import asks whether it is a delivery (**add to stock**), a count (**set the stock**) or to **leave the stock**; importing the same file again warns, and adding its quantities a second time needs confirmation; text numbers follow the file's decimal separator (`1.250,50` or `1,250.50`); line totals, values, discounts and percentages are never taken as a quantity or price; auto-create categories/suppliers/locations; result summary (Imported / Updated / Skipped / Errors); **Download Excel Template**. |
| **Excel export** | All products in the five standard columns (re-importable), all products with every field, current inventory, low stock, stock movement history, Stock IN, Stock OUT, receipt lines, dispatch lines, products per category and per supplier (one sheet each + summary). |
| **Reports** | Period report: received/dispatched units, returns, adjustments, IN vs OUT per day, top dispatched/received products, movements by type, activity by user, adjustments list, stock without sales; stock valuation by category / supplier / zone. |
| **Global search** | Barcode, SKU, product name, supplier, category — full-text index (accent-insensitive, works for Greek); scanning into the search box opens the product. Press `/` to focus it. |
| **Users & roles** | ADMIN (everything), MANAGER (products, inventory, adjustments, import/export, reports, activity log), WAREHOUSE USER (scanner, stock in/out, product lookup). Deactivation / role change / password reset signs the user out immediately. A password set by an administrator is temporary: at the first sign-in the user must choose their own before anything else works. |
| **E-shop** | A separate online shop (`shop/`, `shop-web/`, its own database) fed by this application. In *Settings → E-shop* you paste a key made in the shop's admin; the connection is checked first. New products, stock and prices then reach the shop within about a second. Online orders reserve stock and become dispatch documents here by themselves. The shop sends e-mail to customers through your mail account and backs itself up every day. It goes on its own server with one command (`install-shop.sh`: HTTPS, nightly updates with rollback, copies in cloud storage). See [docs/shop](docs/shop/DEPLOYMENT.md) and the Greek [admin guide](docs/shop/ADMIN_GUIDE.md). |
| **Activity log** | User, action, product, previous value, new value, date, time, IP and user agent — e.g. *"admin changed minimum stock from "10" to "20" on ABC123"*, *"warehouse1 added 30 units to ABC123"*. Login attempts are logged too. |

### Barcode scanners

USB and Bluetooth scanners in **keyboard (HID) mode** work without drivers.
Configure the scanner to send **Enter** (or Tab) after each code.

- On the Scanner, Stock In, Stock Out and Stock count screens the scan field keeps focus, so you can scan continuously without touching the mouse.
- If focus is lost, fast keystroke bursts are still recognised as scans (anywhere in the app a scan opens the product).
- Tip: print the scanner's "Enter suffix" configuration barcode from its manual.

---

## Architecture

```
client/                 React SPA (Vite)
  src/pages/            one file per screen
  src/components/       UI kit, layout, scanner input, charts
  src/lib/              API client, auth, i18n (el.ts = Greek), scanner detection, formatting
server/
  src/db/sql.ts         PostgreSQL access (node-postgres or PGlite, one API; nested transactions = savepoints)
  src/db/migrations.ts  schema (versioned migrations, PostgreSQL from version 100)
  src/db/dump.ts        backups: every table as .json.gz, restorable on any PostgreSQL
  src/db/legacy/        reads the SQLite data of versions up to 1.2 (copied automatically at the first start)
  src/db/seed.ts        demo data
  src/lib/stock.ts      the stock ledger — the ONLY code that changes stock
  src/lib/importer.ts   Excel import validation + import
  src/lib/matching.ts   finding the product of a line by SKU, barcode or description (reliable vs. suggestion)
  src/lib/invoices.ts   supplier invoice lines: matching, saved supplier descriptions/codes, duplicate invoices
  src/lib/shopSync.ts   sends product, stock and price changes to the e-shop (outbox filled by triggers, migration 103)
  src/routes/           REST API
  tests/                API integration tests
shop/                   e-shop backend: catalog, inventory, warehouse sync receiver, orders, payments,
                        e-mail, backups, admin API, public store API — see shop/README.md and docs/shop/
shop-web/               e-shop pages: admin (/admin) and storefront
```

### Stock ledger

Stock is never edited directly. Every change goes through `applyStockChange()`,
which in a single database transaction (write transactions run one at a time, so stock can
never be oversold by simultaneous requests):

1. reads the current quantity (`inventory` row for product + warehouse),
2. computes the new quantity and refuses to go below zero (`409 INSUFFICIENT_STOCK`),
3. updates `inventory.quantity`,
4. inserts an immutable `inventory_transactions` row
   (`quantity_before`, signed `quantity_change`, `quantity_after`, type, user, reference, notes, source document),
5. writes an `audit_logs` entry.

A database `CHECK` guarantees `before + change = after` on every transaction row.
Corrections are made with new transactions (adjustments / reversals); history is never rewritten.

Transaction types: `STOCK_IN`, `STOCK_OUT`, `ADJUSTMENT_PLUS`, `ADJUSTMENT_MINUS`, `RETURN_IN`, `RETURN_OUT`, `INITIAL_STOCK`.

### Database

| Table | Purpose |
|---|---|
| `users` | accounts, bcrypt hash, role, active flag, token version (instant session revocation) |
| `products` | catalog; `sku` UNIQUE (case-insensitive, `citext`), indexes on barcode, name, category, supplier, status; `search_text` (generated, lower case without accents) for Greek search |
| `product_images` | product photos (in the database, so every PC and every backup has them) |
| `categories`, `suppliers` | reference data |
| `warehouses` | multi-warehouse ready (one default warehouse used by the UI today) |
| `warehouse_locations` | `ZONE-RACK-SHELF` per warehouse, UNIQUE(warehouse, code) |
| `inventory` | current quantity + location per product **per warehouse**, UNIQUE(product, warehouse) |
| `inventory_transactions` | the ledger (see above), indexed by product/date, date, type/date, user, source |
| `stock_receipts`, `stock_receipt_items` | goods receipts |
| `stock_dispatches`, `stock_dispatch_items` | dispatches |
| `audit_logs` | activity log with old/new values (JSON), IP, user agent |
| `settings`, `sequences` | app settings, document numbering (`RCV-2026-00001`, `DSP-2026-00001`) |

All tables have primary keys, foreign keys (enforced), `CHECK` constraints and
`created_at` / `updated_at` where applicable. Supporting a second warehouse needs
UI work only (every stock row and transaction already carries `warehouse_id`).

### Security

- Passwords hashed with bcrypt; login rate-limited; constant-time path for unknown users.
- Two-step sign-in (TOTP, RFC 6238: Google/Microsoft Authenticator, 1Password …), set up under *My account* with a QR code:
  - between the password and the code there is only a 5-minute ticket, signed with its own key, which never works as a session;
  - each code works once; 5 wrong codes stop the account's codes for 15 minutes;
  - 10 one-time recovery codes, stored hashed; the authenticator secret is stored encrypted (AES-256-GCM, `SECRETS_KEY` or a key derived from the JWT secret);
  - *Settings → Security* can require it for administrators, or administrators and managers (never for warehouse staff on shared scanners): they can do nothing else until it is set up (`403 TWO_FACTOR_REQUIRED`);
  - a lost phone: an administrator turns it off under *Users*, or on the server `sudo ims reset-two-factor <user>`.
- Session: signed JWT in an `httpOnly`, `SameSite=Strict` cookie (`COOKIE_SECURE=true` over HTTPS). The user is re-loaded on every request, so disabled users / role changes take effect immediately. Changing requests from a page of another site are refused (`Origin` check).
- Authorization is enforced on the server for every endpoint (`requirePermission`), the UI only hides what a role cannot do.
- Temporary passwords (the built-in first one, or one set by an administrator) open nothing but the password change, enforced by the server (`403 PASSWORD_CHANGE_REQUIRED`).
- Demo data loaded from the app adds its demo people **inactive** (their passwords are public); an administrator can activate them with a new password.
- All input validated with Zod; SQL uses bound parameters only (sorting by whitelisted columns); text with NUL characters and numbers beyond the database's range are refused with `400`; Helmet CSP.
- Uploads: product photos are checked by their content (JPG, PNG, WEBP, GIF), at most 5 MB, served only to signed-in users with `nosniff`. Excel exports write every value as plain cell text/numbers, never as a formula.
- Company settings (including server folders) are readable by administrators only.
- Checked on every change in CI: `npm audit` of the production dependencies, CodeQL (high and critical findings fail the build, `.github/codeql-accepted.tsv` lists the accepted ones with reasons), an OWASP ZAP scan of the running e-shop, and a test that requests every API route as every role.

### Main API endpoints

`POST /api/auth/login` · `POST /api/auth/login/verify` · `GET /api/auth/me` · `POST /api/auth/two-factor/{setup|enable|disable|recovery-codes}` ·
`GET|POST /api/products` · `GET|PUT|DELETE /api/products/:id` · `GET /api/products/lookup?code=` ·
`POST /api/stock/scan` · `POST /api/stock/adjust` · `POST /api/stock/count` ·
`GET|POST /api/receipts` · `GET|POST /api/dispatches` · `POST /api/{receipts|dispatches}/:id/cancel` ·
`POST /api/invoices/match` · `POST /api/invoices/commit` · `GET|PUT /api/invoices/layout/:supplierId` · `GET /api/invoices` ·
`GET /api/transactions` · `POST /api/transactions/:id/reverse` ·
`POST /api/import/products/validate` · `POST /api/import/products/commit` · `GET /api/import/template` ·
`GET /api/export/{products|products-full|inventory|low-stock|transactions|documents/:kind|grouped/:by}` ·
`GET /api/dashboard` · `GET /api/reports/{movements|valuation}` · `GET /api/search?q=` · `GET /api/audit` ·
`GET|POST /api/backups` · `POST /api/backups/:file/restore` · `POST /api/backups/restore-upload` · `POST /api/settings/demo-data`
