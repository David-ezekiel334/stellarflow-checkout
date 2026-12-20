# Upgrade notes

This page documents changes between released versions that require action from
integrators or operators. It covers the checkout API behaviour, the SQLite
schema, and anything else that is not backward-compatible with existing code.

---

## v0.1 → v0.2: `sessionToken` added to the checkout creation response

**Introduced in:** `feat/checkout-session-token` (see CHANGELOG.md)

### What changed

`POST /api/checkout` now returns a `sessionToken` field (a 64-character hex
string, 32 random bytes) alongside the existing `orderId`, `uri`, `qrCode`, and
`expiresAt` fields.

The status endpoint's response is now **gated by this token**:

- `GET /api/checkout/:orderId` **without** the `X-StellarFlow-Session-Token`
  header (or with a wrong token) returns HTTP 200 with only
  `{ orderId, status, expiresAt }`. The `label`, `asset`, and `amount` fields
  are absent.
- `GET /api/checkout/:orderId` **with** the matching `X-StellarFlow-Session-Token`
  header returns HTTP 200 with the full payload:
  `{ orderId, status, label, expiresAt, asset, amount }`.

The widget reads only `status` from the polling endpoint and was not affected.
Integrators that show the amount or label from a server-side status poll need to
adopt the header.

### What to do

1. **Store the token per order.** When your server calls `POST /api/checkout`,
   persist the `sessionToken` from the response alongside your order record.

2. **Send the header on status polls.** Pass the stored token in the
   `X-StellarFlow-Session-Token` request header when calling
   `GET /api/checkout/:orderId` from your backend:

   ```http
   GET /api/checkout/12345
   X-StellarFlow-Session-Token: <token from creation response>
   ```

   Without it, `label`, `asset`, and `amount` will not be present in the
   response.

3. **Sessions created before this version.** Sessions that existed in an
   in-memory or SQLite store before upgrading have no `sessionToken` stored. For
   those sessions, the status endpoint always returns the reduced payload
   regardless of what header value is sent — there is nothing to match against.
   Complete or expire those sessions before upgrading in production, or accept
   that their status polls will return the reduced payload permanently.

### SQLite schema migration

The SQLite session store adds a `session_token TEXT` column to the `sessions`
table. The store constructor runs the migration automatically on first startup
after upgrading:

```sql
ALTER TABLE sessions ADD COLUMN session_token TEXT;
```

This is an in-place, non-destructive migration. Existing rows gain a `NULL`
`session_token` column and continue to load correctly as tokenless sessions.
No manual migration step is required; backing up the database before upgrading
is still recommended.

If you manage the schema separately (outside the library's constructor), add the
column with:

```sql
ALTER TABLE sessions ADD COLUMN session_token TEXT;
```

The column is nullable, so the `ALTER TABLE` statement will succeed even on a
table with existing rows.
