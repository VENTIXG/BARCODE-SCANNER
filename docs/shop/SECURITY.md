# E-shop security

## In place (tested)

**Warehouse API**
- HMAC-SHA256 signatures over timestamp, request id and the exact body.
- A ±5 minute timestamp window, and replay protection (each request id is accepted once).
- Constant-time comparison.
- Two keys at once allow rotation. Keys come only from the environment, never from the
  database or a browser.
- Rate limit of 600 requests per minute.

**Admin**
- bcrypt (cost 12) password hashes.
- Sessions:
  - JWT pinned to HS256, in an httpOnly, SameSite=strict cookie scoped to `/api/admin`;
  - Secure in production;
  - ended for all of a user's devices at logout, password change, role change or
    deactivation (token version).
- CSRF: changing requests need the `X-Shop-CSRF` header, which a cross-site page cannot send.
- Login:
  - lockout after 5 failures for 15 minutes;
  - the same answer for an unknown e-mail and a wrong password;
  - rate limit.
- Passwords: temporary passwords allow only changing them; minimum length and letters + digits.
- Permissions are enforced on the server for every route, never only by hiding buttons.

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

**Other**
- Money in exact decimals.
- Database errors are mapped to 400/409 without internals.
- Request ids on every answer; logs carry no request bodies.
- No default credentials in production: the first administrator comes from
  `SHOP_ADMIN_EMAIL`/`SHOP_ADMIN_PASSWORD` or the CLI. In development a random temporary
  password is printed once.
- The warehouse refuses to send over plain HTTP to another computer.
- The warehouse database is never exposed; the shop has its own.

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

- Multi-factor authentication for administrators.
- An HTTPS reverse proxy in front of the shop (Caddy configuration as for the warehouse).
- Dependency scanning in CI for the shop workspace (`npm audit` runs for the whole lockfile).
- A security review after the admin UI exists.
