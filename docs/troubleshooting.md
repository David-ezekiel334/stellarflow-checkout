# StellarFlow Checkout — Troubleshooting Guide

This guide covers ten known failure modes. Each section names the symptom, the
cause as implemented in the codebase, and the concrete next action.

Statements about testable behaviour cite the backing test name in backticks.
Statements that describe configuration or startup behaviour are marked
**[configuration guidance]**.

---

## 1. Every `/api/escrow` route answers 503

**Symptom:** All nine escrow endpoints (`POST /api/escrow`, `POST /api/escrow/:id/submit`,
`POST /api/escrow/:id/release`, `POST /api/escrow/:id/release/submit`,
`POST /api/escrow/:id/refund`, `POST /api/escrow/:id/refund/submit`,
`POST /api/escrow/:id/extend`, `POST /api/escrow/:id/extend/submit`,
`GET /api/escrow/:id`) return HTTP 503 with:
```json
{ "error": "Escrow checkout is not configured. Set ESCROW_CONTRACT_ID and SOROBAN_RPC_URL." }
```

**Cause:** The `notConfigured` guard in `packages/server/src/escrow-router.ts`
fires for every escrow route when `ESCROW_CONTRACT_ID` is unset (or empty). The
guard checks `isConfigured = !!contractId` at router-creation time and
short-circuits all route handlers before any other logic runs.

Backed by tests: `POST /escrow returns 503 when not configured`,
`POST /escrow/:id/submit returns 503 when not configured`,
`POST /escrow/:id/release returns 503 when not configured`,
`POST /escrow/:id/release/submit returns 503 when not configured`,
`POST /escrow/:id/refund returns 503 when not configured`,
`GET /escrow/:id returns 503 when not configured`.

**Fix:** **[configuration guidance]** Set both variables in `packages/demo/.env`
and restart the server:

```
ESCROW_CONTRACT_ID=CABC...   # deployed contract address (C…)
SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
```

The demo server also validates `ESCROW_CONTRACT_ID` at startup via
`StrKey.isValidContract(ESCROW_CONTRACT_ID)` (`packages/demo/src/server.ts`):
if the value is set but not a valid `C…` Stellar contract address (for example,
the `.env.example` placeholder), the server logs an error and exits with code 1
before the router is created. Deploy the contract first
(`contracts/escrow/DEPLOY.md`) and use the returned `C…` address.

---

## 2. Escrow submit returns `POLL_TIMEOUT`

**Symptom:** `POST /api/escrow/:orderId/submit` returns HTTP 504:
```json
{ "error": "RPC error [POLL_TIMEOUT]: Transaction <hash> did not confirm within 30000ms; last error: <rpc message>", "kind": "POLL_TIMEOUT" }
```

**Cause:** `HttpSorobanRpcClient.submitSignedTx` in
`packages/server/src/escrow-session.ts` polls `rpc.getTransaction` every
1500 ms until the transaction reaches `SUCCESS` or `FAILED`. After 30 000 ms
(`POLL_TIMEOUT_MS = 30_000`) without a terminal status it throws
`EscrowRpcError('POLL_TIMEOUT', ...)`. The `detail` field of the error carries
the last error message seen from either the SDK polling path or the raw
JSON-RPC fallback.

The `handleEscrowError` mapper in `packages/server/src/escrow-router.ts`
maps `POLL_TIMEOUT` kind to HTTP 504.

The session **stays `pending`** — it is not moved to `failed`. The same
signed XDR may be resubmitted to `POST /api/escrow/:orderId/submit` without
creating a new session or new XDR (the transaction may have already been
accepted by the network; resubmitting is idempotent at the contract layer
because a duplicate `order_id` returns `AlreadyExists`).

Backed by test: `session stays pending after POLL_TIMEOUT (retryable)`.

**Fix:** **[configuration guidance]** Check the `last error` detail in the
response for the underlying RPC message. Common causes:
- The Soroban RPC endpoint (`SOROBAN_RPC_URL`) is overloaded or temporarily
  unavailable — wait a few seconds and retry the submit call.
- The signed XDR was submitted to Horizon but ledger throughput is congested;
  retry the same signed XDR — the contract rejects a second `deposit` for the
  same `order_id` with `AlreadyExists` (HTTP 409) if it already landed.
- If retries keep timing out, check the Stellar network status at
  https://status.stellar.org and inspect the transaction on
  https://stellar.expert/explorer/testnet.

---

## 3. Escrow submit returns `TX_FAILED`, `SEND_FAILED`, `SIMULATION_FAILED`, or `NETWORK_ERROR`

Each error kind comes from `EscrowRpcError` thrown by
`packages/server/src/escrow-session.ts` and is mapped to an HTTP status by
`handleEscrowError` in `packages/server/src/escrow-router.ts`.

### `TX_FAILED` — HTTP 400

**Symptom:**
```json
{ "error": "RPC error [TX_FAILED]: Transaction <hash> failed on-chain", "kind": "TX_FAILED" }
```

**Cause:** `sendTransaction` accepted the transaction and it reached the
ledger, but it executed with a `FAILED` status. Common causes: the payer's
account has insufficient token balance for the deposit amount, the account
does not hold the SAC token, or a contract precondition (`amount > 0`,
`payer != merchant`) was violated after the simulation step.

Note: the Stellar SDK does not expose a simple path to extract Soroban
contract error codes from a failed transaction's result meta XDR, so
`errorCode` is always `undefined` for `TX_FAILED`. The contract error is
detectable at simulation time via `buildUnsignedContractTx`, but not from
a submitted transaction result.

**Fix:** **[configuration guidance]** Verify the payer's account is funded
and holds the SAC token before resubmitting. Use `GET /api/escrow/:orderId`
to confirm the session is still `pending`, then restart the unsigned → sign →
submit flow for a new session.

### `SEND_FAILED` — HTTP 502

**Symptom:**
```json
{ "error": "RPC error [SEND_FAILED]: sendTransaction rejected: ...", "kind": "SEND_FAILED" }
```

**Cause:** The Soroban RPC endpoint rejected the transaction before it
reached the ledger (`sendTransaction` returned status `"ERROR"`). Common
causes: the XDR is structurally valid but uses wrong sequence numbers or fee
parameters, or the network is temporarily rejecting new transactions.

**Fix:** **[configuration guidance]** Inspect the rejection detail in the
error message. If the sequence number is stale (account was used for another
transaction while the unsigned XDR was in flight), rebuild the unsigned XDR
via `POST /api/escrow` for a new session. For fee issues, check that
`BASE_FEE` is sufficient for current network load.

### `SIMULATION_FAILED` — HTTP 400

**Symptom:**
```json
{ "error": "RPC error [SIMULATION_FAILED]: ...", "kind": "SIMULATION_FAILED" }
```

**Cause:** `buildUnsignedContractTx` or `simulateContract` received a
simulation error from the RPC that did not map to a known contract error
code. This can occur when the contract is not deployed at `ESCROW_CONTRACT_ID`,
the token contract address is not a valid SAC, or the account cannot be
loaded for simulation.

**Fix:** **[configuration guidance]** Confirm `ESCROW_CONTRACT_ID` points to
the deployed contract on the correct network, and that the `tokenContractId`
in the request is a valid SAC contract address (`C…`).

### `NETWORK_ERROR` — HTTP 502

**Symptom:**
```json
{ "error": "RPC error [NETWORK_ERROR]: sendTransaction error: ...", "kind": "NETWORK_ERROR" }
```

**Cause:** A network-level fetch failure prevented the server from reaching
the Soroban RPC endpoint. The endpoint may be offline, the URL may be
wrong, or a firewall is blocking outbound requests.

**Fix:** **[configuration guidance]** Check that `SOROBAN_RPC_URL` is reachable
from the server host. For testnet, the public endpoint is
`https://soroban-testnet.stellar.org`. Verify with a direct `curl` to the
endpoint. If running locally, `http://localhost:8000` is accepted by the
`HttpSorobanRpcClient` constructor but requires a local Soroban node.

---

## 4. Session status is `mismatch`

**Symptom:** `POST /api/escrow/:orderId/submit` returns HTTP 400:
```json
{
  "error": "On-chain record does not match session: ...",
  "txHash": "<hash>",
  "status": "mismatch"
}
```
Or `GET /api/escrow/:orderId` returns `"status": "mismatch"` with a
`reconcileError` field.

**Cause:** After `submitSignedTx` confirmed the deposit on-chain,
`POST /api/escrow/:orderId/submit` calls `EscrowClient.getEscrow()` and
compares the on-chain `payer`, `merchant`, `amount`, and `token` values
against the session. If any field differs, `verifyOnChainRecord` returns a
mismatch description and the session is set to terminal status `mismatch`
(`packages/server/src/escrow-router.ts`, post-confirmation on-chain check).
Funds are on-chain in the escrow contract but the session is not promoted to
`deposited`.

Backed by test:
`400 + mismatch status when on-chain record does not match session after confirmation`.

**Fix:** Funds are safe in the escrow contract — they are not lost.
1. Call `GET /api/escrow/:orderId` and read the `reconcileError` field for
   the specific field mismatch.
2. Find the transaction on a Stellar explorer
   (https://stellar.expert/explorer/testnet or
   https://stellar.expert/explorer/mainnet) using the `txHash` from the
   response.
3. Reconcile manually: the payer can call `refund()` after the timeout, or
   the merchant and payer can agree on a manual resolution using the actual
   on-chain `order_id`.

---

## 5. Widget error modal shows "Failed to create checkout session"

**Symptom:** The StellarFlow widget opens a modal with the message
`❌ Failed to create checkout session: <detail>`. The `stellarflow:error`
DOM event fires on the container element with `detail.message` set to the
raw error.

**Cause:** The widget's `open()` method in
`packages/widget/src/widget.js` calls `apiFetch` for
`GET /api/network` and `POST /api/checkout` in parallel. Any failure in
either call triggers the error path and sets `isOpening = false` so a retry
is possible.

Three common root causes:

1. **Unreachable `data-api-url`** — the checkout server is down or the
   `data-api-url` attribute points to the wrong host. The error detail will
   contain `HTTP 5xx` or a network-level fetch failure. Check the server
   is running and the attribute matches the actual server origin.

2. **Price source failure (server 500)** — `POST /api/checkout` calls the
   configured `PriceSource` (CoinGecko or Reflector). If the price source
   throws (CoinGecko rate-limited, Reflector RPC unreachable), the checkout
   router catches it and returns HTTP 500. The widget's `apiFetch` parses the
   JSON error body; the `stellarflow:error` event carries the `json.error`
   string from the response. Check server logs for `[price]` entries.

3. **Non-JSON proxy error** — a reverse proxy or CDN may return an HTML error
   page (502, 503) instead of JSON. `apiFetch` falls back to `HTTP <status>
   <statusText>` when JSON parsing fails, so the error modal shows
   `HTTP 502 Bad Gateway` rather than a server error message.
   **[configuration guidance]** Check the browser network tab for the raw
   response body of the failing request to `/api/checkout` or `/api/network`.

**How to inspect from the browser:**

```js
document.querySelector('[data-stellarflow]').addEventListener(
  'stellarflow:error',
  (e) => console.log('stellarflow error:', e.detail.message)
);
```

The event `detail.message` is the raw string passed from `apiFetch`
(e.g., `"HTTP 500 Internal Server Error"` or `"Failed to fetch"`).

---

## 6. Cross-origin widget requests refused

**Symptom:** The browser console shows a CORS error when the widget
(served from `https://yourstore.com`) tries to reach the checkout API (served
from a different origin). Requests to `/api/checkout`, `/api/network`, or
`/api/escrow` are blocked by the browser's same-origin policy.

**Cause:** **[configuration guidance]** The demo server in
`packages/demo/src/server.ts` applies:
```ts
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? false;
app.use(cors({ origin: CORS_ORIGIN }));
```
`CORS_ORIGIN` defaults to `false`, which means `cors()` sets no
`Access-Control-Allow-Origin` header — same-origin only. Any cross-origin
request from a different domain is refused by the browser.

**Fix:** **[configuration guidance]** Set `CORS_ORIGIN` to the exact origin
of the storefront embedding the widget:

```
CORS_ORIGIN=https://yourstore.com
```

For local development with a cross-origin setup you can use `*`, but never
deploy `CORS_ORIGIN=*` to production — it allows any origin to call your
checkout API and generate sessions.

---

## 7. Payments that arrived during downtime seem to be missed

**Symptom:** After a server restart, payments that arrived while the server
was down are not confirmed. Sessions remain `pending` indefinitely.

**Cause:** The `FileCursorStore` in `packages/core/src/horizon-listener.ts`
writes the Horizon SSE `paging_token` to a local file after every incoming
message. On startup, `HorizonPaymentListener.start()` calls
`cursorStore.load()` to restore the last saved cursor, then resumes the
Horizon stream from that position rather than from `'now'`. If the cursor
file does not exist (`ENOENT`) the store returns `null` and the listener
falls back to the `cursor` option passed at construction (the demo defaults
to `'now'`, meaning events before the restart are skipped).

```ts
// packages/core/src/horizon-listener.ts FileCursorStore.load()
if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
throw err;  // other errors (e.g. permission denied) are rethrown
```

The `CURSOR_FILE` env var in `packages/demo/src/server.ts` controls the
file path (default: `horizon-cursor.txt` in the project root):
```ts
const CURSOR_FILE = process.env.CURSOR_FILE ?? path.resolve(__dirname, '../../horizon-cursor.txt');
```

**Common symptoms:**
- **`ENOENT`:** The cursor file has never been created (first start, or the
  file was deleted). The listener starts from `'now'` and cannot replay
  historical payments. No error is thrown — this is intentional first-start
  behaviour.
- **Permission denied:** `FileCursorStore.save()` calls `fs.writeFileSync`
  synchronously. If the process cannot write to the file path, the error is
  logged via `console.error('[horizon-listener] cursor save error:', err)` but
  does not crash the listener. However, the cursor is never advanced, so every
  restart replays from whatever was last successfully written (or from `'now'`
  if nothing was ever written).
- **Wrong path in production:** On ephemeral hosts (e.g. Render.com), the
  project root is not a persistent volume and is wiped on deploy. The cursor
  file is lost and payments during downtime cannot be replayed.

Backed by test:
`onerror handler resumes from stored cursor on reconnect, not opts.cursor`.

**Fix:** **[configuration guidance]**
1. Set `CURSOR_FILE` to a path on a persistent volume:
   ```
   CURSOR_FILE=/var/data/horizon-cursor.txt
   ```
2. Ensure the server process has read and write permission on that path.
3. For missed payments already in the past: set `cursor: '0'` temporarily
   (edit `packages/demo/src/server.ts`, or delete the cursor file) to replay
   the full payment history for the merchant address. After the replay
   completes, restore normal operation. Only do this on a fresh database or
   with idempotency checks in place.

---

## 8. The API returns 429

**Symptom:** Requests to any `/api/*` route return HTTP 429:
```json
{ "error": "Too many requests, please try again later." }
```

**Cause:** **[configuration guidance]** The demo server in
`packages/demo/src/server.ts` applies `express-rate-limit` to all `/api`
routes:
```ts
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,  // 1-minute window
  max: 60,              // 60 requests per IP per window
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
});
app.use('/api', apiLimiter);
```

The limit is 60 requests per minute per IP, applied across all API routes
including the widget's polling loop (`GET /api/checkout/:orderId` every 3 s).

**Fix:** **[configuration guidance]** For production deployments with
multiple customers or high polling rates, adjust the rate limiter in
`packages/demo/src/server.ts`:
- Increase `max` (e.g. `max: 300` for 5 req/s per IP).
- Use separate limiters with tighter limits on write endpoints and more
  generous limits on read-only polling endpoints.
- Consider adding Redis-backed distributed rate limiting (`express-rate-limit`
  supports a `store` option) when deploying behind a load balancer so limits
  are shared across instances.

---

## 9. Demo server exits at startup with `MERCHANT_ADDRESS` error

**Symptom:** The server process exits immediately with:
```
ERROR: MERCHANT_ADDRESS is not set or is still the placeholder from .env.example.
  Set a real funded Stellar address in packages/demo/.env before starting the server.
```

**Cause:** **[configuration guidance]** `packages/demo/src/server.ts`
contains a fail-fast guard that runs before anything else:
```ts
const PLACEHOLDER_PREFIX = 'GXXXXXXXXXXXXXXXXXXXX';
if (!MERCHANT_ADDRESS_RAW || MERCHANT_ADDRESS_RAW.startsWith(PLACEHOLDER_PREFIX)) {
  console.error('ERROR: MERCHANT_ADDRESS is not set or is still the placeholder…');
  process.exit(1);
}
```

The guard fires when:
- `MERCHANT_ADDRESS` is not set at all.
- `MERCHANT_ADDRESS` starts with `GXXXXXXXXXXXXXXXXXXXX` (the `.env.example`
  placeholder value).

**Fix:** **[configuration guidance]** Generate a real funded testnet account
using one of these free services, then set `MERCHANT_ADDRESS` to the resulting
`G…` public key:

- **Stellar Laboratory account creator:**
  https://laboratory.stellar.org/#account-creator
  (creates and funds a testnet account in one click)

- **Friendbot faucet (direct API):**
  ```bash
  curl "https://friendbot.stellar.org?addr=GXXXX..."
  ```
  Friendbot funds a new or existing testnet account with 10,000 XLM.

After creating the account:
```bash
cp packages/demo/.env.example packages/demo/.env
# Edit packages/demo/.env and set:
# MERCHANT_ADDRESS=GABCDE...  (your real G... public key)
```

For mainnet, fund a real account via any exchange or wallet and set
`STELLAR_NETWORK=mainnet`. The server logs a startup warning when mainnet
is selected.

---

## 10. Quote expired — sessions show `expired` status on both checkout modes

**Symptom:** `GET /api/checkout/:orderId` returns `"status": "expired"`,
or the widget shows `⏰ Quote expired. Please start over for a fresh price.`

**Cause:** Each checkout session is created with a `PriceQuote` whose
expiry is `createdAt + quoteTtlMs`. The default is **3 minutes**:
```ts
// packages/core/src/price-quote.ts
export const DEFAULT_QUOTE_TTL_MS = 3 * 60 * 1000; // 3 minutes
```

Overridden via `QUOTE_TTL_MS` in `packages/demo/.env` (read in
`packages/demo/src/server.ts`):
```ts
const QUOTE_TTL_MS = parseInt(process.env.QUOTE_TTL_MS ?? '180000', 10);
```

**Classic Horizon mode:** A session in `submitting` status past its
`expiresAt` is swept to `expired` by the session expiry sweep in
`packages/demo/src/server.ts` (runs every `SESSION_SWEEP_INTERVAL_MS`,
default 60 s). `GET /api/checkout/:orderId` also applies the transition on
read for `submitting` sessions.

Backed by test: `GET /:orderId transitions submitting→expired after expiresAt`.

**Soroban Escrow mode:** The escrow flow does not use the quote TTL for
on-chain settlement — the timeout is instead measured in ledgers via the
`timeoutLedgers` parameter. The on-chain payer self-refund window defaults to
518,400 ledgers (≈ 30 days) when `ESCROW_DEFAULT_TIMEOUT_LEDGERS` is not set,
configurable up to 6,307,200 ledgers (≈ 1 year). **[configuration guidance]**
Set the default in `packages/demo/.env`:
```
ESCROW_DEFAULT_TIMEOUT_LEDGERS=518400   # 30 days at ~5 s/ledger
```

**Fix for quote expiry:** **[configuration guidance]** If 3 minutes is too
short for your checkout flow (slow wallet, mobile users), increase
`QUOTE_TTL_MS` in `packages/demo/.env`:
```
QUOTE_TTL_MS=600000   # 10 minutes
```
Note that a longer TTL means the quoted price may be stale during volatile
market periods. The payment validator compares the received amount against
the quote at time of payment; a significantly moved price may cause
underpayment or overpayment flags.

If a session expires, the customer must start over — `POST /api/checkout`
creates a new session with a fresh quote.
