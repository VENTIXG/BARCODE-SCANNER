# E-shop security

## In place (tested)

**Warehouse API**
- HMAC-SHA256 signatures over timestamp, request id and the exact body.
- A ±5 minute timestamp window, and replay protection (each request id is accepted once).
- Constant-time comparison.
- Keys are made in the admin, by administrators.
  - The secret is shown once and stored encrypted; the API never returns it.
  - A key can be revoked, which takes effect at once. Last use is recorded.
  - Keys can also come from `WAREHOUSE_KEYS` in the environment. Several keys at once allow
    rotation.
- Rate limit of 600 requests per minute.
- On the warehouse side, the connection is set in Settings (administrators).
  - It is checked before it is saved, and the secret is never shown again.
  - Plain `http://` is refused, except to the same computer.

**Admin**
- bcrypt (cost 12) password hashes.
- Sessions:
  - JWT pinned to HS256, in an httpOnly, SameSite=strict cookie scoped to `/api/admin`;
  - Secure in production;
  - ended for all of a user's devices at logout, password change, role change or
    deactivation (token version).
- CSRF: changing requests need the `X-Shop-CSRF` header, which a cross-site page cannot send.
- Login:
  - lockout after 5 failures for 15 minutes (passwords and codes together);
  - the same answer for an unknown e-mail and a wrong password;
  - rate limit (failures only).
- Two-step sign-in (TOTP, RFC 6238), set up under *Account* with a QR code:
  - after the password there is only a 5-minute ticket (its own JWT audience), never a session;
  - each code works once (the last time step used is remembered), one step of clock drift
    either side;
  - 10 one-time recovery codes, stored hashed; the secret is stored encrypted (below);
  - turning it on ends the user's other sessions; turning it off or making new recovery codes
    needs the password;
  - *Settings → Security* can require it for administrators: an administrator without it can
    only set it up (`403 TWO_FACTOR_REQUIRED`). Only an administrator who uses it can require
    it, and while it is required it cannot be turned off;
  - a lost phone: another administrator resets it under *Users*, or on the server
    `node shop/dist/cli.js reset-two-factor <email>`.
- Passwords: temporary passwords allow only changing them; minimum length and letters + digits.
- Permissions are enforced on the server for every route, never only by hiding buttons.

**Secrets entered in the admin** (the mail password, warehouse keys, authenticator secrets)
- Encrypted at rest with AES-256-GCM. The key is `SHOP_SECRETS_KEY`, or one derived from
  `SHOP_JWT_SECRET` (HKDF).
- A changed key makes them unreadable: the admin then asks for them again. Nothing else is
  affected.
- Write-only: never returned by the API. The audit log records that they changed, never the
  value.

**E-mail**
- The mail server is checked (connection and sign-in) before it is saved.
- A password is never sent unencrypted to another computer: "no encryption" is accepted only
  for a mail server on the same machine.
- Links in e-mails use the configured public address, never the address a request came to. A
  forged `Host` header therefore cannot put an attacker's site in a password-reset link.
- Messages are queued in the order's transaction, so no order waits on the mail server. They
  are marked `Auto-Submitted`, so out-of-office replies do not loop.

**Backups**
- Daily backups are files readable only by the shop's account (0600), in their own volume.
- Only administrators list and download them, and every download is recorded in the audit
  log.
- Restore is possible only from the server's command line. A stolen admin session can never
  replace the shop's data.
- A restore checks the whole file first and keeps a copy of the current data. It applies all
  or nothing, then ends every staff and customer session.

**HTTPS (Docker)**
- Caddy in front, with automatic certificates, HSTS and a redirect from plain HTTP.
- The session cookie is `Secure` and `HttpOnly` over HTTPS.
- The database port is never published.
- All of this is checked in CI by `deploy/test/shop-docker.sh`.

**Data exposure**
- The store API never returns purchase prices, suppliers, stock values, unpublished or
  archived products.
- Images are served only for public products.

**Validation**
- zod schemas on every input.
- Strict product edits: unknown and warehouse-owned fields are refused, so mass assignment is
  not possible.
- Parameterised SQL everywhere.
- Image type is checked from the file's bytes, not the browser's claim; 8 MB limit.

**Checked on every change (CI)**
- `npm audit` of the production dependencies (moderate and above fail the build), for the
  whole repository and for the Windows app.
- CodeQL static analysis: high and critical findings fail the build. The accepted ones are
  listed with their reasons in `.github/codeql-accepted.tsv`.
- OWASP ZAP baseline scan of the shop running in Docker: any failure fails the build. A full
  active scan was run by hand on 2026-12-01: 0 failures, 113 checks passed.
- A test that requests every admin route as every role and without a session, and hostile
  input tests (SQL, path traversal, mass assignment, oversized and malformed bodies).

**Other**
- Money in exact decimals.
- Database errors are mapped to 400/409 without internals.
- Request ids on every answer; logs carry no request bodies.
- No default credentials in production: the first administrator comes from
  `SHOP_ADMIN_EMAIL`/`SHOP_ADMIN_PASSWORD` or the CLI. In development a random temporary
  password is written to a file only the shop's account can read, never to the log.
- The warehouse refuses to send over plain HTTP to another computer.
- The warehouse database is never exposed; the shop has its own.

**Personal data (GDPR, tested)**
- A customer downloads everything held about the account. The file never holds a password or
  token hash, an order's access token or an internal id.
- Deleting the account needs the password. The account, its addresses, links and cart go;
  orders stay, detached from it, for the tax records (art. 17(3)(b)).
- Staff can download a customer's data (customer service) or delete the account
  (administrators only), on the customer's request. Every export and deletion is recorded.
- The orders file for the accountant is for administrators only, and every download is
  recorded.

**Customers and payments (tested)**
- Customer sessions carry an audience that the admin refuses (and the reverse).
- Customer lockout after 10 failures; one-time hashed tokens for verification and reset;
  reset ends every session; no account enumeration.
- Prices, totals, stock and discounts are calculated on the server only. A total different
  from the server's is refused, and unknown fields (e.g. `price`) are rejected.
- Reservations are atomic, with a guarded update: the last unit is never oversold.
- Stripe webhooks: signature with a 5-minute window; each event processed once; the amount
  is checked against the order.
- Refunds are reserved before the provider is called, so a double click cannot refund twice.

**Imports and feeds (tested)**
- The XML parser refuses DOCTYPE, DTD and external entities (XXE, billion laughs), with
  depth and element limits.
- Downloads (feeds, images):
  - http/https only, no credentials in the URL;
  - every resolved address is checked when connecting, also after redirects followed by
    hand (SSRF, DNS rebinding);
  - time and size limits;
  - image type checked from the bytes.
- Formula-looking text is neutralised in CSV reports and written as text cells in Excel.
- Feed authentication values are write-only: never returned by the API.

## Still to do (before going live)

- An external security review (penetration test) of the deployed shop, on its real domain.
