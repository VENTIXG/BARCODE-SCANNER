# Imports and feeds

## Who owns what

| Change | Where |
|---|---|
| New products, stock, purchase and selling price (Excel: SKU / Barcode Number / Quantity / Purchase Price / Selling Price) | **Warehouse**: its Excel import, invoices, scanner. They reach the shop automatically. |
| Titles, descriptions, brand, category, images, shop price, offer price, SEO, publication | **Shop**: *Admin → Imports & feeds* (files) or automatic feeds. |

A shop import therefore never changes stock. A row for a product the warehouse does not have
is **staged**. *Excel για την αποθήκη* downloads the staged rows as the warehouse's
five-column file (codes as text). Import that file in the warehouse; the products then
arrive in the shop by themselves, and the staged rows disappear.

## Files: Excel (.xlsx, .xls), CSV, XML

1. Choose the file, up to 25 MB and 100,000 rows.
   - CSV: comma or semicolon, UTF-8, decimal comma or point.
   - XML: the product element is detected; another one can be chosen.
2. Check the column mapping.
   - Greek and English titles are recognised: Κωδικός/SKU, Barcode/EAN, Τίτλος/Name,
     Περιγραφή/Description, Μάρκα/Brand, Κατηγορία, Υποκατηγορία, Εικόνα/Images (several
     URLs separated by `|`, space or comma), Τιμή καταστήματος, Τιμή προσφοράς, Δημοσίευση
     (ναι/όχι), Ποσότητα, Τιμή Αγοράς, Τιμή Πώλησης.
   - A mapping can be saved as a template (API: `/api/admin/import-templates`).
3. **Preview.** Every row shows what changes (from → to), or why it is skipped:
   - *new → warehouse*: the warehouse does not have the product;
   - *ambiguous*: a barcode shared by several products and no SKU;
   - *invalid*: no code, or a value that is not a number;
   - *duplicate*: the same product appears earlier in the file.
4. **Apply.** It runs in one transaction.
   - Empty cells keep the stored values.
   - Missing categories (as parent › child) and brands are created.
   - Images download in the background (up to 8 MB each; JPEG/PNG/WebP/GIF).
5. **History.** Each import keeps its summary and a downloadable CSV report of issues.

Matching rules:
- By SKU first: spaces and letter case do not matter, so `abc   123` matches `ABC 123`.
- Otherwise by barcode, leading zeros kept.
- A different *Selling Price* in the file is reported but never applied: change it in the
  warehouse, or use *Τιμή καταστήματος*.

## Automatic feeds

*New feed* → URL, format (XML/CSV), how often (5′, 15′, 30′, 1 h, 6 h, daily), and an
optional authentication header.

1. *Test address* fetches the feed and suggests the mapping. Nothing is applied.
2. Every run: download, skip if unchanged, then preview and apply like a file.

Choose what the feed is:
- **Only changes (incremental)**: a product missing from the feed is left alone.
- **Full list (snapshot)**: a product of this feed missing from it is **unpublished**, never
  deleted, at most *snapshotMaxArchivePercent* (Settings) of the feed's products per run.
  More than that changes nothing and notifies the administrators.

Safety:
- An empty, malformed, or unreachable feed changes nothing. It is recorded as failed and
  notified (first failure, then every fifth).
- Feeds with a DOCTYPE or external entities are refused (XXE).
- Addresses resolving to private, loopback, link-local or metadata networks are refused,
  also after redirects (SSRF). `SHOP_FETCH_ALLOW_PRIVATE=true` lifts this; use it only for a
  feed on your own private network.
- *Pause* stops a feed at once. *Now* runs it immediately.

Samples: [examples/sample-import.csv](examples/sample-import.csv),
[examples/sample-feed.xml](examples/sample-feed.xml).
