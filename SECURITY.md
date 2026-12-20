# Security Policy
 
## Supported versions

| Version | Supported |
|---------|-----------|
| 0.2.x (current) | ✅ |
| 0.1.x | ❌ upgrade to 0.2.x |

## Reporting a vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**
 
Report vulnerabilities by emailing the maintainer or opening a [GitHub Security Advisory](https://github.com/joshuaodoh122-hub/stellarflow-checkout/security/advisories/new).

Include:
- A description of the vulnerability
- Steps to reproduce
- Potential impact
- Any suggested mitigations

We aim to acknowledge reports within 48 hours and to publish a fix or mitigation within 14 days for critical issues.

## Security design

### Non-custodial invariant

StellarFlow is strictly non-custodial in both checkout modes.

**Classic Horizon flow:** Funds flow directly from the customer's wallet to the merchant's
configured Stellar address. The server observes the blockchain and updates session state —
it never touches funds.

- Funds flow **directly** from the customer's wallet to the merchant's configured Stellar address.
- The StellarFlow server holds **no private keys**.
- The server has **no signing authority** over any funds.
- There is no intermediary account or pooling.

**Soroban escrow flow:** Funds are held on-chain in the escrow smart contract, not by the
server. The non-custodial invariant is maintained with respect to the server:

- The server never holds or sees a private key.
- The server constructs unsigned transactions and returns them to the caller's wallet to sign.
- All contract invocations (`deposit`, `release`, `refund`) are signed by the caller's own
  wallet — the server has no signing authority.
- The escrow contract holds funds on-chain between deposit and release/refund. This is
  transparent and verifiable on-chain.

Any code path that would give the server signing authority over funds in either flow is a
**critical vulnerability**, regardless of whether it is intentional.

### Idempotency

Every payment event is deduplicated by transaction hash before an order is marked paid. A redelivered Horizon event, a server restart, or a reconnect cannot double-credit an order. The `IdempotencyStore` must persist across restarts in production — the in-memory implementation provided is for testing and the demo only.

### Payment validation

The following conditions are enforced on every incoming payment. Failing any check flags the payment for merchant review — it is **never silently accepted**:

- Correct destination address
- Correct MEMO_ID (matching the order)
- Correct asset (code + issuer)
- Amount ≥ quoted amount
- Payment received within the quote expiry window

### Subresource Integrity

The widget script runs inside third-party merchant pages. Merchants must load it with a Subresource Integrity (SRI) hash to protect against supply-chain attacks:

```html
<script
  src="https://cdn.example.com/stellarflow-widget.js"
  integrity="sha384-REPLACE_WITH_HASH"
  crossorigin="anonymous"
></script>
```

Generate the hash:
```bash
openssl dgst -sha384 -binary packages/widget/dist/stellarflow-widget.js | openssl base64 -A
```

### Recommended Content Security Policy

Merchants embedding the widget should use:

```
Content-Security-Policy:
  default-src 'self';
  script-src 'self' https://cdn.example.com;
  connect-src 'self'
    https://horizon-testnet.stellar.org
    https://api.coingecko.com
    https://albedo.link
    https://wallet.xbull.app
    https://lobstr.co
    https://stellarwalletskit.dev;
  img-src 'self' data: https:;
  style-src 'self' 'unsafe-inline';
  frame-ancestors 'none';
```

For mainnet, replace `horizon-testnet.stellar.org` with `horizon.stellar.org`.

**Notes on the wallet connect-src entries:** The Stellar Wallets Kit (bundled in
`stellarflow-widget.js`) opens wallet connection endpoints at runtime. Without the
four wallet URLs above, browsers block the wallet kit's connection requests and
wallet-connect mode silently fails. The QR/deep-link (SEP-0007) path is unaffected.

**Why `img-src 'self' data: https:`:** Wallet icons are loaded from
`https://stellar.creit.tech/wallet-icons/` and `https://uni.onekey-asset.com/`
by the Stellar Wallets Kit. `https:` allows any HTTPS image origin; it is broader
than an exact allowlist but is the conventional choice when the upstream library can
add new wallet icons without a CSP update. Do not use `*` (which would allow `http:`).

**No `unsafe-inline` in `script-src`:** The demo page loads its initialisation script
from `/demo.js` (an external file) rather than an inline `<script>` block, so
`'unsafe-inline'` is not required in `script-src`.

### Input validation

- All API endpoints validate input types and reject invalid values with 400 responses.
- `orderId` values are parsed as `BigInt` to prevent integer overflow.
- Amounts are compared as fixed-point integers (stroops) to avoid floating-point precision errors.
- Classic checkout orderIds are small sequential `MEMO_ID` integers by design (memos must stay small integers), so they are not secret. The unauthenticated `GET /api/checkout/:orderId` status poll therefore returns a reduced payload — `orderId`, `status`, and `expiresAt` only — with HTTP 200, so enumerating sequential ids reveals nothing beyond status transitions of guessable ids. `POST /api/checkout` also returns a one-time `sessionToken` (32 random bytes, hex); sending it as the `X-StellarFlow-Session-Token` header on the status request returns the full session payload (label, asset, amount). A missing or wrong token yields the reduced payload, never a 401/403, so simple polling clients keep working. The token is compared with the shared timing-safe helper in `packages/server/src/auth.ts`; the escrow flow needs no equivalent because its orderIds are already unguessable 32-byte values.

### Testnet default

Testnet is the default in every config, example, and script. Mainnet requires explicit opt-in and triggers a startup warning. This prevents accidental mainnet transactions during development.

### HTTP webhook signing

`createHttpWebhookHandler()` delivers events over HTTP with HMAC-SHA256 request signing.
Every POST request includes an `X-StellarFlow-Signature: sha256=<hex>` header computed
over the exact JSON body bytes. Merchants should verify this header before processing the
event.

**Verification helper (recommended):**

`@stellarflow/server` exports `verifyWebhookSignature(secret, rawBody, signatureHeader)`
which handles the `sha256=` prefix check, the `timingSafeEqual` comparison, and the
length-mismatch guard safely. Import it instead of copying the snippet:

```typescript
import { verifyWebhookSignature } from '@stellarflow/server';

// Express — use express.raw() to get the raw body bytes BEFORE JSON parsing.
app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.headers['x-stellarflow-signature'] as string;
  if (!verifyWebhookSignature(process.env.WEBHOOK_SECRET!, req.body, sig)) {
    res.status(401).send('Invalid signature');
    return;
  }
  const event = JSON.parse(req.body.toString('utf8'));
  // ... handle event
  res.sendStatus(200);
});
```

A complete Express receiver with signature verification, deduplication via
`X-StellarFlow-Delivery-Id`, and typed event handling is in
[`docs/examples/webhook-receiver/`](../docs/examples/webhook-receiver/).

**Key points:**
- Use `express.raw()` (not `express.json()`) so the body is available as a `Buffer`
  before JSON parsing; re-serialising a parsed object may change whitespace and invalidate
  the signature.
- `verifyWebhookSignature` uses `timingSafeEqual` for the final comparison to prevent
  timing-oracle attacks, and returns `false` safely for missing or malformed headers.
- The `WEBHOOK_SECRET` must match the secret passed to `createHttpWebhookHandler()` on
  the server side. See `packages/demo/.env.example` for configuration.
- Each delivery attempt for the same event carries the same `X-StellarFlow-Delivery-Id`
  header (hex of 16 random bytes). Use this header to deduplicate retries: record the
  id on first receipt and discard any subsequent request with the same id.

## Known limitations (v1)

- **Session and idempotency stores.** `SqliteSessionStore` and `SqliteIdempotencyStore`
  ship in `@stellarflow/server` (`packages/server/src/sqlite-store.ts`). The demo server
  still uses the in-memory stores by default; wiring the SQLite stores into the demo is
  tracked separately. Do not use the in-memory stores for production.
- **HTTP webhook delivery.** `createHttpWebhookHandler()` ships in `@stellarflow/server`
  (`packages/server/src/http-webhook-handler.ts`) and is documented in this file's
  webhook signing section above. Delivery is retried up to 3 attempts (initial + 2
  retries) with delays of 1 s then 5 s between attempts. Network errors and 5xx
  responses are retried; a non-429 4xx is treated as a permanent rejection with no
  retry. After all attempts are exhausted the failure is logged but never propagated
  into `SessionManager`. Each delivery includes an `X-StellarFlow-Delivery-Id` header
  (16 random bytes as hex) that is fixed for the event and identical across all retry
  attempts, so merchant endpoints can deduplicate retried deliveries.

### Release API key (`RELEASE_API_KEY`)

`POST /api/escrow/:id/release` and `POST /api/escrow/:id/release/submit` are
protected by a Bearer token (`RELEASE_API_KEY`). The comparison uses
`crypto.timingSafeEqual` to prevent timing-oracle attacks.

**Production behaviour (when `NODE_ENV=production`):**
- If `RELEASE_API_KEY` is not set, both endpoints return `503` with a clear
  message. The server logs a startup warning. Release and refund are **not**
  open by default in production.

**Non-production behaviour:**
- If `RELEASE_API_KEY` is not set, both endpoints are open (dev convenience).
  Never deploy to production without setting this variable.

See also [docs/troubleshooting.md](docs/troubleshooting.md) — §1 (503 on escrow routes) for the full `notConfigured` guard behaviour and §3 for RPC error kinds.

---

## Soroban escrow contract security (v0.2)

The escrow contract (`contracts/escrow`) holds real customer and merchant funds in a
Soroban smart contract. The following trust assumptions apply.

### What the contract guarantees

- **Funds cannot be permanently locked.** After the timeout window (default: 30 days /
  518,400 ledgers), the original payer can always reclaim their funds by calling
  `refund()`. The contract enforces this on-chain — no off-chain intervention is needed.
- **Only the recorded merchant can release funds.** The `release()` function calls
  `require_auth()` on the address stored in the escrow record at deposit time. A
  different address cannot impersonate the merchant.
- **Only payer or merchant can refund.** The `refund()` function explicitly checks
  that `caller == record.payer || caller == record.merchant` before calling
  `require_auth()`. Any other caller gets `NotAuthorized`.
- **No over-settlement.** `release()` and `refund()` take an explicit `amount` that
  must satisfy `0 < amount <= remaining`, where `remaining` is the balance the
  escrow record still holds. A call above the remaining balance fails with
  `InvalidAmount` (8) and moves no funds; the stored `remaining` is the
  authoritative cap, so partial settlements can never drain more than was
  deposited.
- **No double-deposit.** Depositing with a duplicate `order_id` returns `AlreadyExists`
  without touching funds.

### Trust assumptions

- **Funds are only as safe as the merchant and payer key security.** If the merchant's
  private key is compromised, an attacker can call `release()` and drain the escrow.
  If the payer's key is compromised, an attacker can call `refund()` after the timeout.
  There is no multi-sig or additional key security in v0.2.
- **There is no arbitration for disputed fulfilment in v0.2.** If the merchant claims
  to have fulfilled and the payer disagrees, there is no on-chain dispute resolution.
  The payer's only recourse is to wait for the timeout and then call `refund()`. A
  future version may add a third-party arbiter role.
- **Partial settlement is bounded but not arbitrated.** `release()` and
  `refund()` accept an amount up to the remaining balance, so a merchant can
  release part of an order and refund the rest without either party waiting
  for the timeout. The server validates the requested amount exactly like the
  deposit amount (positive integer string, at most the session's remaining
  balance) and rejects any submitted XDR whose amount argument differs from
  the request or exceeds that balance. There is still no arbiter and no split
  across multiple beneficiaries.
- **The timeout is approximate.** The timeout is measured in ledger sequence numbers
  at ~5 s/ledger. Actual wall-clock time may differ slightly depending on network
  conditions. The `deposited_at` field in the escrow record is canonical — use
  `deposited_at + timeout_ledgers` to determine the exact unlock ledger.

### Non-custodial invariant (maintained)

The StellarFlow server does not hold or have signing authority over escrow funds.
All contract invocations are signed by the caller's wallet (payer or merchant).
The server constructs unsigned transactions and coordinates the flow — it never
sees a private key.

---

## Soroban escrow threat model (v0.2)

### XDR substitution (deposit argument forgery)

**Threat:** A payer signs a deposit transaction with a different merchant, a smaller amount, a different token, a different `order_id`, or a different timeout, then submits it via `POST /api/escrow/:id/submit`. Without argument validation, the server would mark the session `deposited` even though the on-chain escrow does not match the agreed-upon order — the merchant could ship goods against an escrow worth almost nothing or belonging to a different session.

**Mitigation (XDR argument validation):** The submit endpoint decodes the signed XDR with `@stellar/stellar-sdk` and validates every argument before sending anything to the network. Checks (in order):

1. XDR parses as a `Transaction` (not `FeeBump`)
2. Exactly one `invokeHostFunction` operation
3. Host function type is `invokeContract` (not `uploadContractWasm` or `createContract`)
4. Operation has no per-op source account, OR it equals `session.payerAddress`
5. Transaction source account equals `session.payerAddress`
6. Invoked contract ID equals `session.contractId`
7. Method name equals `"deposit"`
8. `arg[0]` payer equals `session.payerAddress` (exact string match)
9. `arg[1]` merchant equals `session.merchantAddress` (exact string match)
10. `arg[2]` amount equals `BigInt(session.amount)` (exact bigint — no loose comparison)
11. `arg[3]` token equals `session.tokenContractId` (exact string match)
12. `arg[4]` order\_id equals `session.orderId` bytes (exact 32-byte Buffer comparison)
13. `arg[5]` timeout\_ledgers equals `session.requestedTimeoutLedgers` (exact u32 match)

Failure on any check returns 400 and the XDR is discarded — nothing is sent to the network.

**Mitigation (post-confirmation on-chain check):** After `submitSignedTx` returns a hash, `getEscrow()` is called and the on-chain `payer/merchant/amount/token` are verified against the session a second time. A mismatch sets terminal status `mismatch` — the session is never marked `deposited`. This defence-in-depth guard catches any inconsistency that slips past XDR validation (e.g., a bug in the decoder).

The same structural checks apply to release and refund submit endpoints (method name, contract ID, order\_id, tx source verified against session.merchantAddress / callerAddress), plus an amount check: the release/refund amount argument must equal the requested settlement amount exactly and must not exceed the session's remaining amount. Post-confirmation, the server reads the on-chain record and only maps the terminal statuses (`Released`/`Refunded`) when the record reports them; a partial settlement keeps the session `deposited` with the on-chain `remaining` balance copied into the session.

### Settlement amount tampering (partial release/refund forgery)

**Threat:** A merchant or payer signs a release/refund transaction whose amount argument is larger than the session's remaining balance (draining more than agreed, or failing on-chain with `InvalidAmount` after the fee was paid), or differs from the amount the server built into the unsigned XDR (e.g., a modified wallet flow submits a self-crafted transaction).

**Mitigation (request validation):** `/release` and `/refund` accept an optional `amount` string validated exactly like the deposit amount — positive integer string in the token's smallest unit — and additionally `<= session.remainingAmount`. Omitting it settles the full remaining amount. An invalid or oversized amount returns 400 before any XDR is built.

**Mitigation (XDR argument validation):** `/release/submit` requires exactly two release arguments (`order_id`, `amount`) and `/refund/submit` exactly three (`order_id`, `caller`, `amount`); the amount argument must equal the requested settlement amount (exact bigint comparison) and must not exceed `session.remainingAmount`. Legacy no-amount XDR shapes are rejected with 400.

**Mitigation (post-confirmation remaining check):** After submission the server re-reads the escrow record. A partial operation must report status `Held` with the decremented `remaining`; only a record reporting `Released`/`Refunded` maps the session to `fulfilled`/`refunded`. The session's `remainingAmount` is updated from the on-chain value, so a later partial request is bounded by the real on-chain balance rather than a stale session copy.

### Order-ID predictability

**Threat:** If order IDs are derived from a counter that resets on server restart, an attacker can guess the next order ID and deposit against it (with wrong amounts, tokens, or parties) before the legitimate payer, blocking the legitimate deposit with `AlreadyExists` on-chain.

**Mitigation:** Each session is assigned a cryptographically random 32-byte `orderId` generated with `crypto.randomBytes(32)` (Node built-in). IDs are not derivable from session counter, timestamp, or any other observable value. The counter used for `sessionId` (human-facing) is separate from the on-chain `orderId`. Two sessions created consecutively will have statistically independent, non-guessable order IDs.

### Replay of a submitted deposit

**Threat:** An attacker replays a previously submitted signed deposit XDR to create a duplicate on-chain deposit for the same `order_id`.

**Mitigation (contract layer):** The escrow contract rejects any `deposit()` call for an `order_id` that already exists in persistent storage (`EscrowError::AlreadyExists` code 1). The contract is the canonical guard — the server cannot be bypassed.

**Mitigation (server layer):** The in-flight guard (`Set<string>`) prevents concurrent duplicate submits. A second concurrent submit attempt is rejected with 409 before XDR validation. Once the session transitions to `deposited` or `mismatch`, the status check rejects any further submit with 409.

### Merchant key handling

**Non-custodial invariant:** The StellarFlow server never holds or requests the merchant's private key on the normal HTTP request path.

- `POST /api/escrow/:id/release` returns an unsigned release XDR for the merchant to sign in their own wallet.
- The server only calls `buildUnsignedContractTx` (simulates + assembles footprint) — no signing authority.
- The `invokeContract` method (which accepts a signer callback) is explicitly documented as scripts/tests-only and must never be called from an HTTP handler.

**Threat:** If a merchant's private key is compromised, an attacker can call `release()` and drain the escrow to the merchant's address — but not to any other address. The contract enforces `record.merchant.require_auth()`.

### Timeout semantics and payer protection

**What the timeout protects against:** If a merchant never calls `release()` and never calls `refund()`, the payer's funds would be locked forever without the timeout mechanism.

**How it works:** The `timeout_ledgers` parameter (default: 518,400 ledgers ≈ 30 days at ~5s/ledger) is stored on-chain at deposit time. After `deposited_at + timeout_ledgers` ledgers have passed, the payer may call `refund()` unilaterally. Before that ledger, `EscrowError::TimeoutNotElapsed` is returned.

**Risks to communicate to users:**
- The timeout is measured in ledger sequence numbers, not wall clock time. Actual elapsed time may differ slightly from the ledger estimate.
- The payer cannot get funds back before the timeout without the merchant's co-operation.
- There is no arbiter or dispute resolution in v0.2 — if fulfilment is disputed, the payer must wait for the timeout.

### Session store persistence

The escrow session store is pluggable (`EscrowSessionStore`): the default `InMemoryEscrowSessionStore` keeps sessions in process memory, and `SqliteEscrowSessionStore` persists them to the SQLite database selected with `ESCROW_SESSION_STORE=sqlite` (it reuses `SQLITE_DB_PATH`, sharing the file with the classic session and idempotency stores). With the SQLite backend a server restart keeps every escrow session — including sessions whose deposit was confirmed but not yet settled — so submits can still be validated and settled against those orders. Amounts are stored as exact decimal strings and the session-id counter is seeded from the highest persisted value, so a restart never re-issues an identifier.

With the in-memory default a restart loses session state. On-chain funds remain safe inside the escrow contract, but the server no longer knows those sessions and cannot validate submits for them; `GET /api/escrow/:id` reconciles only sessions that still exist in the store. The same trade-off applies to the classic `SessionStore` (`SESSION_STORE=memory|sqlite`). For production, select the SQLite backend for both stores (or provide your own `EscrowSessionStore` implementation against Postgres or similar) and back `SQLITE_DB_PATH` with a persistent volume.

### Rate limiting

The `/api/escrow` routes are subject to the same rate limiter configured in `packages/demo/src/server.ts` (60 req/min per IP). For production, consider separate, more aggressive limits on the write endpoints (`/submit`, `/release`, `/refund`).

See also [docs/troubleshooting.md](docs/troubleshooting.md) — §8 (429 responses) and §6 (CORS) for configuration guidance.

