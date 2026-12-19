# StellarFlow Checkout

Lets merchants accept USDC and XLM with Stellar's ~5 second finality and low network fees.
 
[![CI](https://github.com/joshuaodoh122-hub/stellarflow-checkout/actions/workflows/ci.yml/badge.svg)](https://github.com/joshuaodoh122-hub/stellarflow-checkout/actions/workflows/ci.yml)
[![Contracts CI](https://github.com/joshuaodoh122-hub/stellarflow-checkout/actions/workflows/contracts.yml/badge.svg)](https://github.com/joshuaodoh122-hub/stellarflow-checkout/actions/workflows/contracts.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Stellar: Testnet](https://img.shields.io/badge/Stellar-Testnet-blue)](https://developers.stellar.org/docs/fundamentals-and-concepts/testnet-and-pubnet)
 
---

## Troubleshooting

If you hit a 503 on escrow routes, a `POLL_TIMEOUT`, a widget error modal, CORS
failures, missed payments after downtime, rate limiting, or a startup exit on
`MERCHANT_ADDRESS`, see **[docs/troubleshooting.md](docs/troubleshooting.md)**
for a step-by-step guide covering ten common failure modes.

---

## Examples

Ready-to-run examples are in [`docs/examples/`](docs/examples/):

| Example | Description |
|---------|-------------|
| [`docs/examples/plain-html/`](docs/examples/plain-html/) | Drop-in HTML page — embed the widget with one `<script>` tag and no build tooling |
| [`docs/examples/server-side/`](docs/examples/server-side/) | Compilable TypeScript wiring for SQLite stores, the Horizon listener, and HTTP webhooks |

---

## Two checkout modes: Classic Horizon and Soroban Escrow

StellarFlow supports two independent checkout modes. They can run on the same server simultaneously.

| Mode | How it works | Settlement | Best for |
|------|-------------|-----------|----------|
| **Classic Horizon** | SEP-0007 URI → customer wallet → Stellar payment → Horizon SSE | Direct (customer → merchant) | Digital downloads, immediate fulfilment, lowest friction |
| **Soroban Escrow** | Unsigned XDR → wallet signs → funds locked in contract → merchant releases | Via contract (customer → contract → merchant) | Delayed fulfilment, physical goods, orders needing a trust window |

**Choose escrow when:** fulfilment takes time (shipping, service delivery), the customer wants a refund window, or you want on-chain proof of the payment lifecycle.

**Choose classic when:** you fulfil instantly, want lowest transaction overhead, or your customers are already familiar with SEP-0007 wallets.

---

## Verified on Stellar testnet

The full deposit → release and deposit → refund flows were run against a live Stellar testnet contract on 2026-11-23. All four transactions confirmed on-chain.

| Field | Value |
|-------|-------|
| Contract ID | `CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB` |
| WASM SHA-256 | `a74369ff5b2f3ea1782edda28d0374113545639a255e51a2a3bdac38fc19ccc1` |
| Run date | 2026-11-23 |
| Token | native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |

**Transactions (Stellar testnet):**

| Flow | Tx hash | Link |
|------|---------|------|
| Order A deposit | `b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178` | [view](https://stellar.expert/explorer/testnet/tx/b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178) |
| Order A release | `82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796` | [view](https://stellar.expert/explorer/testnet/tx/82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796) |
| Order B deposit | `d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf` | [view](https://stellar.expert/explorer/testnet/tx/d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf) |
| Order B refund | `053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c` | [view](https://stellar.expert/explorer/testnet/tx/053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c) |

**What this proves:** the full server HTTP lifecycle (deposit, on-chain confirmation, release, refund) works against a real Soroban contract; the 13-argument XDR validation rejects a wrong-merchant deposit with HTTP 400 before anything reaches chain; the `scValToNative` status shape `["Held"]` is decoded correctly end-to-end.

**What this does NOT prove:** the timeout-based payer refund path, `extend_escrow_ttl`, partial release/refund amounts (covered by the real-XDR CI tests, not the live script, which settles full amounts), event contents on-chain, any token other than native XLM, mainnet, load, or any security audit.

See [`docs/testnet-proof.md`](docs/testnet-proof.md) for the full terminal output, order IDs, build commands, and a detailed account of two bugs found and fixed earlier the same day.

**To reproduce:**

```bash
# 1. Install stellar-cli 30.0.1
curl -L https://github.com/stellar/stellar-cli/releases/download/v30.0.1/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz \
  -o stellar-cli.tar.gz && tar xzf stellar-cli.tar.gz && sudo mv stellar /usr/local/bin/stellar

# 2. Build the contract
stellar contract build
# → target/wasm32v1-none/release/stellarflow_escrow.wasm

# 3. Deploy to testnet
stellar contract deploy \
  --wasm target/wasm32v1-none/release/stellarflow_escrow.wasm \
  --source <funded-identity> \
  --network testnet

# 4. Configure environment
export ESCROW_CONTRACT_ID=<contract-id-from-step-3>
export SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
export STELLAR_NETWORK=testnet

# 5. Start the demo server
cd packages/demo
ESCROW_CONTRACT_ID=$ESCROW_CONTRACT_ID SOROBAN_RPC_URL=$SOROBAN_RPC_URL npm run dev &

# 6. Run the proof script
cd ../..
npx ts-node scripts/escrow-testnet-demo.ts
```

---

## Soroban escrow — honest status (v0.2)

**What is built and tested:**

| Component | Status | Evidence |
|-----------|--------|----------|
| Rust escrow contract (`contracts/escrow`) | ✅ 47 unit tests (run `cargo test --locked`; see the Contracts CI badge) | `contracts/escrow/src/lib.rs`, [`contracts/escrow/README.md`](contracts/escrow/README.md) |
| `HttpSorobanRpcClient` (real SDK integration) | ✅ implemented and unit-tested (see CI badge for current totals) | `packages/server/src/escrow-session.ts` |
| `POST /api/escrow` + release/refund/extend submit endpoints | ✅ real-XDR supertest tests (see CI badge) | `packages/server/src/__tests__/escrow-router.test.ts` |
| Deposit XDR: full 6-arg validation (payer/merchant/amount/token/order_id/timeout) | ✅ one test per arg | `escrow-router.test.ts` |
| Partial release/refund: request amount validation, XDR amount-argument validation, and remaining-balance session tracking | ✅ real-XDR supertest tests | `escrow-router.test.ts` |
| Post-confirmation on-chain record verification | ✅ mismatch test | `escrow-router.test.ts` |
| Testnet proof script | ✅ written, typechecks | `scripts/escrow-testnet-demo.ts` |
| Live testnet run | ✅ **Run 2026-11-23** — deposit/release (Order A) and deposit/refund (Order B) confirmed on-chain | See [Verified on Stellar testnet](#verified-on-stellar-testnet) above and [`docs/testnet-proof.md`](docs/testnet-proof.md) |

Counts are not hard-coded per component to avoid staleness. As of 2026-12-20 the
suite was **47 Rust contract tests** (`cargo test --locked` in `contracts/escrow`)
and **532 TypeScript tests across 22 suites** (`npm test`). For the current
numbers see the CI badges at the top of this file, or regenerate them:

```bash
( cd contracts/escrow && cargo test --locked )   # Rust contract tests
npm test                                        # TypeScript tests
```

The escrow contract **is** run in CI. `.github/workflows/contracts.yml` runs, on
every push/PR touching `contracts/**`:

- `cargo fmt --check`
- `cargo clippy --locked --target wasm32v1-none -- -D warnings`
- `cargo test --locked`
- `cargo build --locked --target wasm32v1-none --release` (WASM build, artifact uploaded)

using Rust stable with the `wasm32v1-none` target and stellar-cli v28.1.0.

---

## Escrow trust model

**What the server validates before forwarding a deposit to the chain:**

1. XDR parses as a `Transaction` (not `FeeBump`)
2. Exactly one `invokeHostFunction` operation
3. Host function type is `invokeContract` (not `uploadContractWasm` or `createContract`)
4. Operation has no per-op source account, OR it equals `session.payerAddress`
5. Transaction source account equals `session.payerAddress`
6. Invoked contract ID equals `session.contractId` (ESCROW_CONTRACT_ID)
7. Method name equals `"deposit"`
8. `arg[0]` payer equals `session.payerAddress` (exact)
9. `arg[1]` merchant equals `session.merchantAddress` (exact)
10. `arg[2]` amount equals `BigInt(session.amount)` (exact bigint — no loose comparison)
11. `arg[3]` token equals `session.tokenContractId` (exact)
12. `arg[4]` order\_id equals `session.orderId` bytes (exact 32-byte comparison)
13. `arg[5]` timeout\_ledgers equals `session.requestedTimeoutLedgers` (exact)

After the deposit transaction confirms on-chain, `getEscrow()` is called and the on-chain payer/merchant/amount/token are verified against the session a second time before setting status to `deposited`. A mismatch sets terminal status `mismatch` — the session is never promoted.

**For release/submit and refund/submit:** same structural checks, with method == `"release"` / `"refund"`, tx source == merchant (release) or caller (refund), the order\_id argument verified exactly, and the amount argument verified exactly against the requested settlement amount and bounded by the session's remaining amount.

**What the wallet signs:** Everything. The server returns unsigned XDR; the wallet signs it; the server validates the signed XDR before submitting. The server never holds or sees a private key.

**Session state:** In-memory only. A server restart loses session state. On-chain funds are still safe — the escrow contract holds them independently — but the server will lose knowledge of sessions created before the restart. Use `GET /api/escrow/:orderId` to reconcile once the session is re-created from on-chain data.

**Single token per order:** Each escrow session is for one SAC token contract. The token is fixed at session creation and enforced in XDR validation.

**Partial settlement:** `release` and `refund` accept an optional `amount` (positive integer string in the token's smallest unit, at most the session's remaining amount). Omitting it settles the full remaining amount — the pre-partial behaviour. A partial operation transfers only that amount on-chain, keeps the session `deposited`, and decrements the session's `remainingAmount`; the first operation that settles the remainder moves the session to the terminal status (`fulfilled` / `refunded`). The server validates the requested amount and rejects any submitted XDR whose amount argument differs from the requested amount or exceeds the remaining amount.

**Contract behaviour (v0.2):** The on-chain contract defines its own behaviour independently of the server; the full function/auth/error/event table is in [`contracts/escrow/README.md`](contracts/escrow/README.md). In short: `deposit` rejects `amount <= 0` (`InvalidAmount`, code 8), `payer == merchant` (`SameParty`, code 9), and `timeout_ledgers` above `MAX_TIMEOUT_LEDGERS` (`TimeoutTooLong`, code 10) — all before any token transfer or storage write. `release(order_id, amount)` and `refund(order_id, caller, amount)` require `0 < amount <= remaining`, where `remaining` is the balance still held (initialised to the deposited amount and stored in the escrow record); they transfer exactly `amount`, decrement `remaining`, and keep the status `Held` while `remaining > 0`. The call that brings `remaining` to zero writes the terminal status (`Released`/`Refunded`) to storage **before** the token transfer (checks-effects-interactions). Each state change emits an event (`Deposited`, `Released`, `Refunded`); the settlement events carry the transferred amount and the post-operation `remaining`, and the refund event also records `caller`. Persistent storage entries have a TTL: `deposit`/`release`/`refund` extend it on each call, but extension is **not automatic** — for a held escrow that sits idle, a payer or keeper bot must call `extend_escrow_ttl(order_id)` before the entry is archived.

**Timeout bounds:** The contract rejects `timeout_ledgers` above `MAX_TIMEOUT_LEDGERS` (6,307,200 ≈ 1 year at ~5 s/ledger) and has **no minimum** — passing `0` means "use the default" (`DEFAULT_TIMEOUT_LEDGERS`, 518,400 ≈ 30 days). A caller invoking the contract directly can therefore pass `0` for the default, or any value from 1 to 6,307,200. The HTTP router (`escrow-router.ts`) additionally enforces a floor of `MIN_TIMEOUT_LEDGERS` (1) when `timeoutLedgers` is supplied: omit it to use the default, or supply an integer in `[1, 6307200]`. The router never sends `0` to the contract.

**Remaining limitations (v0.2):**
- Partial settlement is amount-only — release/refund take a single amount per call; there is no multi-party split or arbitrary beneficiary list
- No third-party arbitration — if merchant claims fulfilment and payer disagrees, payer must wait for timeout
- Single token per order — one SAC token contract per escrow
- Session store is in-memory — server restart loses escrow session state (same limitation as classic checkout)
- The contract is exercised in CI (fmt, clippy, tests, WASM build — see the Contracts CI badge above). The full signed-transaction demo (`scripts/escrow-testnet-demo.ts`) is not run by CI — it requires funded accounts and a live testnet deployment. It was run manually on 2026-11-23; see [`docs/testnet-proof.md`](docs/testnet-proof.md).

**Soroban SDK note:** This integration uses `@stellar/stellar-sdk@^17.4.0` which ships full Soroban support (`rpc.Server`, `Contract`, `nativeToScVal`, `scValToNative`, `rpc.assembleTransaction`). The package is listed as a dependency of `@stellarflow/core` and all server and script imports use this package.

---

## Security model and limitations

Truthfully, from the code (see [SECURITY.md](SECURITY.md) for the full design):

- **Non-custodial.** The server holds no private key and has no signing
  authority in either mode. Classic: funds go customer → merchant directly.
  Escrow: funds are held on-chain by the contract; the server only builds
  unsigned XDR and submits wallet-signed XDR (`packages/server/src/escrow-session.ts`,
  `packages/server/src/checkout-router.ts`).
- **In-memory session store (demo default).** The default `InMemorySessionStore`
  (`packages/server/src/session-manager.ts`) loses all session state on
  restart. On-chain escrow funds stay safe — the contract holds them — but the
  server forgets the sessions; reconcile with `GET /api/escrow/:orderId`.
  `SqliteSessionStore` and `SqliteIdempotencyStore` ship in `@stellarflow/server`
  (`packages/server/src/sqlite-store.ts`); wiring them into the demo server is
  tracked separately.
- **One token per escrow session, pinned by the server.** Each escrow session
  fixes one SAC token at creation and the server rejects a deposit whose token
  differs (`escrow-router.ts` XDR validation, arg[3]). The contract itself has
  **no token whitelist** — it accepts any SAC address — so the server-side pin
  is the token protection, not the contract. A malicious token could misreport
  a transfer; see [`contracts/escrow/README.md`](contracts/escrow/README.md).
- **Partial settlement is server-validated.** `release(order_id, amount)`
  and `refund(order_id, caller, amount)` transfer only the requested amount
  (bounded by the stored `remaining` balance) and keep the escrow `Held` until
  the balance reaches zero. The HTTP layer validates the requested amount like
  the deposit amount (positive integer string, at most the session's remaining
  balance) and rejects submitted XDR whose amount argument differs from the
  request or exceeds the remaining balance. There is still no third-party
  arbiter and no split across multiple beneficiaries.
- **Payer-chosen timeout, validated by the server.** The depositor picks
  `timeout_ledgers`; the server requires it in `[1, 6307200]` when supplied
  (`escrow-router.ts`), and the contract rejects values above
  `MAX_TIMEOUT_LEDGERS`. The payer may self-refund only after
  `deposited_at + timeout_ledgers`.
- **CORS.** The demo server uses `cors({ origin: CORS_ORIGIN })` where
  `CORS_ORIGIN` defaults to `false` (same-origin; cross-origin requests are
  refused unless `CORS_ORIGIN` is set) (`packages/demo/src/server.ts`).
- **Rate limiting.** `express-rate-limit` applies 60 requests/minute per IP to
  all `/api` routes (`packages/demo/src/server.ts`). Tune for production.
- **`/api/sessions` guard.** `GET /api/sessions` is open by default; when
  `SESSIONS_API_KEY` is set it requires `Authorization: Bearer <key>`
  (`checkout-router.ts`). It is a demo/dashboard convenience — leave the key
  unset only in local dev.
- **Release/refund write endpoints.** `POST /api/escrow/:id/release[/submit]`
  require a Bearer `RELEASE_API_KEY`, compared with `crypto.timingSafeEqual`;
  production returns 503 if the key is unset (`escrow-router.ts`, SECURITY.md).
- **Price quotes depend on CoinGecko by default.** The default `CoinGeckoPriceSource`
  fetches XLM/USDC prices from the CoinGecko free API with a 3-minute TTL
  (`DEFAULT_QUOTE_TTL_MS` in `packages/core/src/price-quote.ts`). This is an
  external dependency. `ReflectorPriceSource` ships in `@stellarflow/core`
  (`packages/core/src/reflector-price-source.ts`) as an alternative on-chain oracle;
  wiring it into the demo server is tracked separately.
- **Unaudited.** Neither the server nor the escrow contract has been
  professionally audited. Testnet is the default; mainnet is opt-in with a
  startup warning. Use at your own risk.

---

## How to run the testnet proof

The proof was run on 2026-11-23 and is recorded in [`docs/testnet-proof.md`](docs/testnet-proof.md). To reproduce it:

```bash
# 1. Install stellar-cli 30.0.1 (the version used for the recorded run)
curl -L https://github.com/stellar/stellar-cli/releases/download/v30.0.1/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz \
  -o stellar-cli.tar.gz && tar xzf stellar-cli.tar.gz && sudo mv stellar /usr/local/bin/stellar

# 2. Build the contract (stellar contract build handles wasm32v1-none automatically)
stellar contract build
# → target/wasm32v1-none/release/stellarflow_escrow.wasm  (13038 bytes as of commit 487b672)

# 3. Deploy to testnet
stellar contract deploy \
  --wasm target/wasm32v1-none/release/stellarflow_escrow.wasm \
  --source <your-funded-identity> \
  --network testnet
# Note the contract ID printed (C...)

# 4. Configure environment
export ESCROW_CONTRACT_ID=<contract-id-from-step-3>
export SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
export STELLAR_NETWORK=testnet

# 5. Start the demo server
cd packages/demo
ESCROW_CONTRACT_ID=$ESCROW_CONTRACT_ID SOROBAN_RPC_URL=$SOROBAN_RPC_URL npm run dev &
# Wait for: [server] Listening on port 3000

# 6. Run the testnet proof script
cd ../..
npx ts-node scripts/escrow-testnet-demo.ts
```

The script funds throwaway testnet accounts via Friendbot, runs the negative check, Order A (deposit → release), and Order B (deposit → refund), and prints every transaction hash with Stellar Expert links.

---

## What problem this solves

Small digital-download shops and independent creators pay 2–3%+ per transaction to
payment processors, wait 1–3 business days for settlement, and face high FX fees for
cross-border payments.

Stellar offers:
- ~5 second settlement finality
- Fees of ~0.00001 XLM per transaction (fractions of a cent)
- Native USD stablecoin support (USDC via Circle)
- A global, permissionless payment rail

The missing piece is a **drop-in checkout widget** that works without a custodian,
without per-wallet integration, and without platform-specific plugins.
StellarFlow is that piece.

---

## How it works

```
Customer Browser                        Merchant Backend
      │                                       │
      │  1. Click "Pay with Stellar"          │
      │──POST /api/checkout──────────────────▶│
      │                                       │ creates CheckoutSession
      │◀─{ sep0007Uri, qrDataUrl, orderId }───│ fetches XLM/USDC price
      │                                       │ (CoinGecko, 3-min TTL)
      │  2. Renders QR + deep link            │
      │                                       │
      │  3. Customer opens wallet             │
      │     signs SEP-0007 payment            │
      │──────────────────────────────────────▶ Stellar Network (~5s)
      │                                              │
      │  4. Widget polls GET /api/checkout/:id       │ Horizon SSE stream
      │                                       │◀─────┘
      │                                       │ memo-matched, idempotency-checked
      │◀─{ status: 'paid' }──────────────────│ fires payment.confirmed webhook
      │
      │  5. stellarflow:paid DOM event
```

Key design decisions:
- **Memo scheme:** `MEMO_ID` (uint64) — natively indexed by Horizon, human-readable.
- **Price source:** CoinGecko free tier with 3-minute expiry. Swappable via `PriceSource` interface.
- **Non-custodial:** funds go directly customer → merchant. StellarFlow never holds keys.
- **Cursor persistence:** Horizon SSE cursor saved to disk after every message so payments
  that arrive during server downtime are not silently missed on restart.
- **XDR validation:** the `/submit` endpoint validates destination, asset, amount, and
  MEMO_ID before forwarding to Horizon — prevents request forgery.
- **Claimable-balance deliveries:** when a wallet settles a checkout as a `create_claimable_balance`
  operation (which wallets use when the merchant account cannot hold the asset directly), the
  Horizon listener recognises the record and emits a `PaymentEvent` with the merchant as the
  recipient, provided the merchant address appears in the claimant list. The balance is not
  claimed on the merchant's behalf — that would require signing authority — but the session
  proceeds through memo-matching and confirmation as normal.

Full rationale in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Packages

| Package | Description |
|---------|-------------|
| [`@stellarflow/core`](packages/core) | Memo matching, idempotency, price quoting, SEP-0007 URI generation, Horizon SSE listener |
| [`@stellarflow/server`](packages/server) | Express router, session manager, payment processor, tx builder |
| [`@stellarflow/widget`](packages/widget) | Vanilla JS embeddable widget (no framework dependency) |
| [`@stellarflow/demo`](packages/demo) | Reference storefront demonstrating the full checkout loop |

---

## Quick start (testnet)

### Prerequisites

| Tool | Version | Install |
|------|---------|---------|
| Node.js | ≥ 22.12 | [nodejs.org](https://nodejs.org) |
| npm | ≥ 10 | bundled with Node |
| A funded Stellar testnet account | — | [Stellar Laboratory](https://laboratory.stellar.org/#account-creator) |

### 1. Clone and install

```bash
git clone https://github.com/joshuaodoh122-hub/stellarflow-checkout.git
cd stellarflow-checkout
npm install
```

### 2. Configure

```bash
cp packages/demo/.env.example packages/demo/.env
```

Edit `packages/demo/.env` and set **at minimum**:

```
MERCHANT_ADDRESS=GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
STELLAR_NETWORK=testnet
```

All other fields have sensible defaults for testnet. See `packages/demo/.env.example`
for the full reference.

### 3. Build

```bash
npm run build
```

### 4. Start the demo server

```bash
cd packages/demo && npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The console will print:

```
[stellarflow] Merchant: GXXX...
[horizon] Cursor file: /path/to/stellarflow-checkout/horizon-cursor.txt
[server] Listening on port 3000
```

The cursor file persists the Horizon stream position across restarts. Change its
location with `CURSOR_FILE` in your `.env`.

### 5. Test a payment

Use [Stellar Laboratory](https://laboratory.stellar.org/#txbuilder) or any
SEP-0007-compatible testnet wallet (Freighter with testnet mode enabled) to pay
the generated QR code.

---

## Embed the widget

```html
<script src="stellarflow-widget.js"
  integrity="sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  crossorigin="anonymous"></script>
<div
  data-stellarflow
  data-api-url="https://yourstore.com"
  data-fiat-amount="9.99"
  data-asset="XLM"
  data-label="Digital Download Pack"
></div>
<script>StellarFlow.init();</script>
```

Listen for payment events:

```js
document.addEventListener('stellarflow:paid', (e) => {
  // e.detail.orderId — fulfil the order
  fulfil(e.detail.orderId);
});

document.addEventListener('stellarflow:review', (e) => {
  // e.detail.orderId, e.detail.status — flag for manual review
});
```

Two notes for self-hosting deployments. Set `ORIGIN_DOMAIN` in
`packages/demo/.env` only when the checkout server is reachable at a public
HTTPS host — SEP-0007 wallets must fetch that domain's
`/.well-known/stellar.toml` to validate the request, so leaving it unset
(the default) simply omits the `origin_domain` parameter from checkout URIs.
The demo server serves `/.well-known/stellar.toml` itself, built at request
time from the resolved network's passphrase, so a configured host running this
server satisfies the wallet-side lookup without any extra file to deploy.

---

## Server-side integration

### Handle webhooks

```typescript
import { SessionManager } from '@stellarflow/server';

const manager = new SessionManager(store);

manager.onWebhook((event) => {
  switch (event.type) {
    case 'payment.confirmed':
      fulfil(event.session.orderId, event.txHash);
      break;
    case 'payment.underpayment':
      flagForReview(event.session.orderId, event.reason);
      break;
    case 'payment.review_required':
      flagForReview(event.session.orderId, event.reason);
      break;
  }
});
```

### Start the Horizon listener

```typescript
import { HorizonPaymentListener, FileCursorStore } from '@stellarflow/core';

const listener = new HorizonPaymentListener(merchantAddress, {
  network: 'testnet',
  cursor: 'now',                                      // fallback on first start
  cursorStore: new FileCursorStore('./horizon-cursor.txt'), // persists across restarts
});

// Must be awaited — loads the saved cursor before opening the SSE stream
await listener.start(
  async (event) => { await processor.process(event); },
  (err) => console.error('[horizon]', err),
);
```

If you omit `cursorStore`, `InMemoryCursorStore` is used (cursor lost on restart —
fine for tests, not for production).

---

## Contract interface

### `POST /api/checkout`

Create a checkout session.

**Body:** `{ fiatAmount: number, assetCode: 'XLM' | 'USDC', label?: string }`

**Returns:**
```json
{
  "orderId": "1",
  "status": "pending",
  "sessionToken": "3f9c…64 hex chars…",
  "quote": { "cryptoAmount": "99.9000000", "assetCode": "XLM", "pricePerUnit": 0.1, "fiatAmount": 9.99, "expiresAt": "..." },
  "payment": { "destination": "GXXX...", "sep0007Uri": "web+stellar:pay?...", "qrDataUrl": "data:image/png;base64,..." }
}
```

`sessionToken` is a one-time per-session capability (32 random bytes, hex). Send it
back as the `X-StellarFlow-Session-Token` header on the status endpoint to receive
the full session payload.

### `GET /api/checkout/:orderId`

Poll session status. OrderIds are small sequential integers (they double as the
payment `MEMO_ID`), so this endpoint never exposes order contents to an
unauthenticated poller.

**Without `X-StellarFlow-Session-Token` (or with a wrong token)** — HTTP 200:
```json
{ "orderId": "1", "status": "pending", "expiresAt": "2026-12-18T12:00:00.000Z" }
```

**With the matching `X-StellarFlow-Session-Token` header** — HTTP 200:
```json
{ "orderId": "1", "status": "pending", "label": "Order #1", "expiresAt": "2026-12-18T12:00:00.000Z", "asset": { "code": "XLM" }, "amount": "99.9000000" }
```

Statuses are `pending`, `submitting`, `paid`, `expired`, `underpayment`,
`wrong_asset`, or `review_required`.

### `POST /api/checkout/:orderId/tx`

Build an unsigned payment transaction for in-browser wallet signing.

**Body:** `{ customerAddress: string }`

**Returns:** `{ txXdr: string, networkPassphrase: string }`

### `POST /api/checkout/:orderId/submit`

Validate and submit a signed transaction XDR to Horizon. Validates destination,
asset, amount, and MEMO_ID before forwarding — prevents request forgery.

**Body:** `{ signedTxXdr: string }`

### `GET /api/sessions`

List all sessions (for merchant dashboard / demo use).

### `GET /api/network`

Returns `{ network, networkPassphrase, horizonUrl }` — used by the widget to
initialise the Stellar Wallets Kit without hardcoded config.

---

## Soroban escrow API

All nine endpoints share a base path of `/api/escrow`. The escrow router requires
`ESCROW_CONTRACT_ID` and `SOROBAN_RPC_URL` to be set; every endpoint returns
`503 Service Unavailable` if either is absent.

### `POST /api/escrow`

Create an escrow session and receive an unsigned deposit transaction XDR to pass
to your wallet for signing.

**Authentication:** none

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `payerAddress` | `string` | ✅ | Stellar public key of the payer (`G...`) |
| `merchantAddress` | `string` | ✅ | Stellar public key of the merchant (`G...`) — must differ from `payerAddress` |
| `tokenContractId` | `string` | ✅ | Stellar contract address of the SAC token (`C...`) |
| `amount` | `string` | ✅ | Positive integer string in token smallest units (e.g. `"10000000"` for 1 XLM) |
| `timeoutLedgers` | `number` | ❌ | Ledgers until payer self-refund is allowed (`1`–`6307200`); omit to use the server default |

**Response `201 Created`:**

```json
{
  "orderId": "a1b2c3d4...",
  "sessionId": "1",
  "status": "pending",
  "unsignedDepositXdr": "<base64-XDR>",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "createdAt": "2026-01-01T00:00:00.000Z"
}
```

**Errors:** `400` (invalid fields or same payer/merchant), `503` (escrow not configured)

---

### `POST /api/escrow/:orderId/submit`

Submit the wallet-signed deposit XDR. Validates all 13 XDR arguments against the
session before forwarding to the Soroban RPC, then verifies the on-chain record
after confirmation.

**Authentication:** none

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedDepositXdr` | `string` | ✅ | Wallet-signed transaction XDR (base64) |

**Response `200 OK`:**

```json
{
  "txHash": "deadbeef...",
  "status": "deposited",
  "orderId": "a1b2c3d4..."
}
```

**Errors:** `400` (invalid/mismatched XDR, on-chain mismatch), `404` (session not found), `409` (session not pending or submit already in progress), `503` (escrow not configured)

---

### `POST /api/escrow/:orderId/release`

Build an unsigned release XDR. Only valid after a confirmed deposit.

**Authentication:** `Authorization: Bearer <RELEASE_API_KEY>` (required in production; open in non-production when `RELEASE_API_KEY` is unset)

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `merchantAddress` | `string` | ✅ | Must match the merchant recorded in the session |
| `amount` | `string` | ❌ | Positive integer string (token smallest unit) to release partially; must not exceed the session's remaining amount. Omit to release the full remaining amount |

**Response `200 OK`:**

```json
{
  "unsignedReleaseXdr": "<base64-XDR>",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "orderId": "a1b2c3d4...",
  "amount": "10000000",
  "remainingAmount": "10000000"
}
```

`amount` is the settlement amount encoded into the XDR (the full remaining
amount when the request omitted `amount`); `remainingAmount` is the balance the
server still tracks as held before this operation.

**Errors:** `400` (invalid address, invalid/oversized `amount`), `401` (bad or missing Bearer key), `403` (address mismatch), `404` (session not found), `409` (session not in `deposited` state), `503` (escrow not configured or no key in production)

---

### `POST /api/escrow/:orderId/release/submit`

Submit the wallet-signed release XDR to transfer funds from the escrow contract to the merchant.

**Authentication:** `Authorization: Bearer <RELEASE_API_KEY>` (same requirement as `/release`)

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedReleaseXdr` | `string` | ✅ | Wallet-signed release transaction XDR |
| `amount` | `string` | ❌ | Settlement amount the XDR is expected to carry; omit when the XDR settles the full remaining amount |

**Response `200 OK`:**

```json
{
  "txHash": "deadbeef...",
  "status": "fulfilled",
  "orderId": "a1b2c3d4...",
  "remainingAmount": "0"
}
```

A partial release returns `"status": "deposited"` with the post-operation
`remainingAmount`; the terminal `"fulfilled"` status is returned only when the
on-chain record reports `Released`.

**Errors:** `400` (invalid/mismatched XDR — including an amount argument that differs from the requested amount or exceeds the remaining amount — or on-chain status other than `Held`/`Released`), `401` (auth), `404` (not found), `409` (not deposited or already in progress), `503` (not configured)

---

### `POST /api/escrow/:orderId/refund`

Build an unsigned refund XDR. Can be called by either the payer or the merchant.

**Authentication:** none

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `callerAddress` | `string` | ✅ | Stellar public key of the caller — must be the payer or merchant for this session |
| `amount` | `string` | ❌ | Positive integer string (token smallest unit) to refund partially; must not exceed the session's remaining amount. Omit to refund the full remaining amount |

**Response `200 OK`:**

```json
{
  "unsignedRefundXdr": "<base64-XDR>",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "orderId": "a1b2c3d4...",
  "amount": "10000000",
  "remainingAmount": "10000000"
}
```

**Errors:** `400` (invalid address, invalid/oversized `amount`), `403` (caller is neither payer nor merchant), `404` (session not found), `409` (session not in `deposited` state), `503` (escrow not configured)

---

### `POST /api/escrow/:orderId/refund/submit`

Submit the wallet-signed refund XDR to return funds from the escrow contract to the payer.

**Authentication:** none

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedRefundXdr` | `string` | ✅ | Wallet-signed refund transaction XDR |
| `callerAddress` | `string` | ✅ | Must be the payer or merchant for this session |
| `amount` | `string` | ❌ | Settlement amount the XDR is expected to carry; omit when the XDR settles the full remaining amount |

**Response `200 OK`:**

```json
{
  "txHash": "deadbeef...",
  "status": "refunded",
  "orderId": "a1b2c3d4...",
  "remainingAmount": "0"
}
```

A partial refund returns `"status": "deposited"` with the post-operation
`remainingAmount`; the terminal `"refunded"` status is returned only when the
on-chain record reports `Refunded`.

**Errors:** `400` (invalid/mismatched XDR — including an amount argument that differs from the requested amount or exceeds the remaining amount — or on-chain status other than `Held`/`Refunded`), `403` (caller mismatch), `404` (not found), `409` (not deposited or already in progress), `503` (not configured)

---

### `POST /api/escrow/:orderId/extend`

Build an unsigned `extend_escrow_ttl` transaction XDR. The contract call only
extends the persistent-storage TTL of the escrow entry; it moves no funds and
changes no status, so the session stays `deposited` and the on-chain status
stays `Held`. Callable by either the payer or the merchant (a keeper bot signs
as one of them); see [`contracts/escrow/README.md`](contracts/escrow/README.md)
for why manual TTL extension is needed for long-held escrows.

**Authentication:** none (same as `/refund` — the operation cannot move funds or change escrow state)

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `callerAddress` | `string` | ✅ | Stellar public key of the caller — must be the payer or merchant for this session; becomes the transaction source account |

**Response `200 OK`:**

```json
{
  "unsignedExtendXdr": "<base64-XDR>",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "orderId": "a1b2c3d4..."
}
```

**Errors:** `400` (invalid address), `403` (caller is neither payer nor merchant), `404` (session not found), `409` (session not in `deposited` state), `503` (escrow not configured)

---

### `POST /api/escrow/:orderId/extend/submit`

Submit the wallet-signed `extend_escrow_ttl` XDR. Validates the transaction
(single `invokeContract` operation against the session's contract, method
`extend_escrow_ttl`, single `order_id` argument equal to the session's order
ID, transaction source equal to the requesting `callerAddress`) before
forwarding it to the Soroban RPC.

**Authentication:** none

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedExtendXdr` | `string` | ✅ | Wallet-signed extend transaction XDR (base64) |
| `callerAddress` | `string` | ✅ | Must be the payer or merchant for this session |

**Response `200 OK`:**

```json
{
  "txHash": "deadbeef...",
  "status": "deposited",
  "orderId": "a1b2c3d4..."
}
```

The response reports `status: "deposited"` because the escrow status on-chain
remains `Held` — only the storage TTL changed.

**Errors:** `400` (invalid/mismatched XDR, on-chain status ≠ `Held` after confirmation), `403` (caller mismatch), `404` (not found), `409` (not deposited or an extend submission already in progress), `503` (not configured)

---

### `GET /api/escrow/:orderId`

Read the current session state and the on-chain escrow record.

**Authentication:** none

**Response `200 OK`:**

```json
{
  "orderId": "a1b2c3d4...",
  "status": "deposited",
  "onChain": {
    "payer": "GPAY...",
    "merchant": "GMER...",
    "amount": "10000000",
    "remaining": "10000000",
    "token": "CTOKEN...",
    "status": "Held",
    "deposited_at": 54321,
    "timeout_ledgers": 518400
  },
  "reconcileError": null,
  "session": {
    "sessionId": "1",
    "payerAddress": "GPAY...",
    "merchantAddress": "GMER...",
    "tokenContractId": "CTOKEN...",
    "amount": "10000000",
    "remainingAmount": "10000000",
    "network": "testnet",
    "contractId": "CCONTRACT...",
    "createdAt": "2026-01-01T00:00:00.000Z"
  }
}
```

`onChain` is `null` if the deposit has not yet been confirmed on-chain.
`reconcileError` is a non-null string if the on-chain record fields do not match
the session (payer, merchant, amount, or token mismatch).

**Errors:** `404` (session not found), `503` (escrow not configured)

---

### Full deposit → release flow (curl example)

```bash
# 1. Create the escrow session and get the unsigned XDR
curl -s -X POST https://yourstore.com/api/escrow \
  -H 'Content-Type: application/json' \
  -d '{
    "payerAddress":    "GPAY...",
    "merchantAddress": "GMER...",
    "tokenContractId": "CTOKEN...",
    "amount":          "10000000",
    "timeoutLedgers":  518400
  }' | tee session.json

ORDER_ID=$(jq -r .orderId session.json)
XDR=$(jq -r .unsignedDepositXdr session.json)

# 2. Sign the XDR with your wallet (shown here as a placeholder)
SIGNED_XDR=$(sign_with_wallet "$XDR")

# 3. Submit the signed deposit
curl -s -X POST "https://yourstore.com/api/escrow/$ORDER_ID/submit" \
  -H 'Content-Type: application/json' \
  -d "{\"signedDepositXdr\": \"$SIGNED_XDR\"}"
# → { "txHash": "...", "status": "deposited", "orderId": "..." }

# 4. Merchant: get the unsigned release XDR
curl -s -X POST "https://yourstore.com/api/escrow/$ORDER_ID/release" \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <RELEASE_API_KEY>' \
  -d '{"merchantAddress": "GMER..."}' | tee release.json

RELEASE_XDR=$(jq -r .unsignedReleaseXdr release.json)
SIGNED_RELEASE=$(sign_with_wallet "$RELEASE_XDR")

# 5. Submit the signed release
curl -s -X POST "https://yourstore.com/api/escrow/$ORDER_ID/release/submit" \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <RELEASE_API_KEY>' \
  -d "{\"signedReleaseXdr\": \"$SIGNED_RELEASE\"}"
# → { "txHash": "...", "status": "fulfilled", "orderId": "...", "remainingAmount": "0" }

# Partial settlement: pass an `amount` to /release and the same `amount` to
# /release/submit to release only part of the held balance. The session stays
# "deposited" and the response carries the decremented remainingAmount:
#   /release      → { ..., "amount": "4000000", "remainingAmount": "10000000" }
#   /release/submit → { "txHash": "...", "status": "deposited", "remainingAmount": "6000000" }

# Optional: extend the escrow entry's storage TTL (payer or merchant caller).
# The on-chain status stays "Held" and the session stays "deposited".
curl -s -X POST "https://yourstore.com/api/escrow/$ORDER_ID/extend" \
  -H 'Content-Type: application/json' \
  -d '{"callerAddress": "GPAY..."}' | tee extend.json

EXTEND_XDR=$(jq -r .unsignedExtendXdr extend.json)
SIGNED_EXTEND=$(sign_with_wallet "$EXTEND_XDR")

curl -s -X POST "https://yourstore.com/api/escrow/$ORDER_ID/extend/submit" \
  -H 'Content-Type: application/json' \
  -d "{\"signedExtendXdr\": \"$SIGNED_EXTEND\", \"callerAddress\": \"GPAY...\"}"
# → { "txHash": "...", "status": "deposited", "orderId": "..." }

# 6. Confirm final state
curl -s "https://yourstore.com/api/escrow/$ORDER_ID"
# → { "status": "fulfilled", "onChain": { "status": "Released", ... }, ... }
```

---

## Development

```bash
npm install        # install all workspace dependencies
npm run build      # compile all TypeScript packages
npm run typecheck  # type-check without emitting
npm run lint       # ESLint
npm test           # run all tests (see CI badge; 372 across 17 suites as of 2026-11-23)
npm run test:coverage  # with coverage report
```

Run a single package:

```bash
cd packages/core && npm test
cd packages/server && npm test
```

---

## Switching to mainnet

> ⚠️ **Mainnet uses real funds. There is no undo.**

1. Set `STELLAR_NETWORK=mainnet` in your `.env`
2. Set `MERCHANT_ADDRESS` to a funded mainnet Stellar account
3. Acknowledge the warning printed at server startup
4. Update your CSP to allow `https://horizon.stellar.org`

---

## Known limitations

1. **No sybil resistance / allow-list.** Any Stellar address can initiate a payment.
   Add an allow-list or minimum-stake requirement at the application layer if needed.

2. **USDC depeg guard (opt-in).** By default USDC quotes are pegged at exactly
   $1.00 and the price source is never called for USDC. Opting in with
   `QUOTE_USDC_MODE=market` (demo env var) or
   `QuoteServiceOptions.usdcMode: 'market'` makes the service price USDC from
   the configured price source — CoinGecko returns the `usd-coin` market price,
   and Reflector keeps its stablecoin short-circuit — under the same TTL cache
   as XLM. In market mode the service refuses to quote when the fetched price
   deviates from $1.00 by more than `usdcMaxPegDrift` (default $0.02,
   configurable via `QuoteServiceOptions.usdcMaxPegDrift` or
   `QUOTE_USDC_MAX_PEG_DRIFT` in the demo): `quote()` throws `PegDriftError`
   carrying the observed price, the checkout request fails through its existing
   error path, and the widget shows its error modal instead of quoting a crypto
   amount the payment validator would then demand exactly.

3. **No automated refunds.** Stellar has no native transaction reversal. See
   [ARCHITECTURE.md](ARCHITECTURE.md) for the manual refund process.

4. **In-memory session storage (demo default).** `SqliteSessionStore` and
   `SqliteIdempotencyStore` are implemented in `packages/server/src/sqlite-store.ts`.
   The remaining gap is wiring them into the demo server, which is tracked separately.

5. **No time-based session expiry sweep for pending sessions.** A `setInterval` sweep
   in the demo server already transitions `submitting` sessions past `expiresAt` to
   `expired`, and the `GET /api/checkout/:id` endpoint transitions `submitting`
   sessions on read. The remaining gap is expiring sessions still in `pending` status,
   which is tracked separately.

6. **Soroban escrow: live testnet run completed 2026-11-23.** The server
   validates every XDR argument and verifies the on-chain record after confirmation.
   As of 2026-11-23 there were 143 escrow TypeScript tests across
   3 suites (`npm test`; see the CI badge for current totals) and 35 Rust contract
   tests run in CI (`cargo test --locked`). The full deposit/release/refund
   flow was run against the live testnet on 2026-11-23: Order A (deposit → release)
   and Order B (deposit → merchant voluntary refund) both confirmed on-chain against
   contract `CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB`. The
   timeout-based payer refund, `extend_escrow_ttl`, event inspection, non-XLM tokens,
   and mainnet were not covered. The HTTP surface for TTL extension
   (`POST /api/escrow/:id/extend[/submit]`) now exists and is covered by offline
   tests, and the proof script contains Order C (payer timeout refund), Order D
   (TTL extension), and a `getEvents` inspection step — but that extended script
   has **not** been run against a live network yet. See
   [`docs/testnet-proof.md`](docs/testnet-proof.md)
   and the [Verified on Stellar testnet](#verified-on-stellar-testnet) section above.

7. **Confirmation polling falls back to raw RPC status on SDK parse errors.** When the
   SDK's `getTransaction` throws (for example due to XDR metadata formats it cannot parse),
   `submitSignedTx` falls back to a plain JSON-RPC `getTransaction` call that reads only
   the `result.status` string and never decodes XDR. The last error seen on either path
   is included in the `POLL_TIMEOUT` detail if the deadline expires before a final status
   is reached.

8. **Status decoding is covered by tests built from real SDK values.** `_decodeEscrowRecord`
   is tested with inputs constructed using `xdr`, `nativeToScVal`, and `scValToNative` from
   the installed `@stellar/stellar-sdk` — not hand-written mock objects — so the shapes
   tested are the same shapes the real Soroban contract returns. A SDK sanity suite pins
   the `scValToNative` output shapes (vec, i128, address, u32, bytes); a future SDK upgrade
   that changes those shapes will fail the sanity suite before the decoder breaks silently.

---

## Roadmap

| Version | Feature |
|---|---|
| v0.2 | Soroban escrow checkout (built, unit-tested, and live testnet run completed 2026-11-23; see [docs/testnet-proof.md](docs/testnet-proof.md)) |
| Shipped in v0.2 | Escrow: partial releases/refunds (`release(order_id, amount)` / `refund(order_id, caller, amount)` with server-side amount validation and per-session remaining balance) |
| v0.2 (future) | Escrow: third-party arbitration (no arbiter role in current version) |
| Shipped in `@stellarflow/core` | Reflector on-chain price oracle (`ReflectorPriceSource` via `PriceSource` interface; `packages/core/src/reflector-price-source.ts`, tested in `packages/core/src/__tests__/reflector-price-source.test.ts`); demo wiring tracked separately |
| Shipped in `@stellarflow/server` | Persistent session and idempotency stores (`SqliteSessionStore`, `SqliteIdempotencyStore`; `packages/server/src/sqlite-store.ts`, tested in `packages/server/src/__tests__/sqlite-store.test.ts`); demo wiring tracked separately |
| Shipped in `@stellarflow/server` | HTTP webhook delivery with HMAC signing (`createHttpWebhookHandler`; `packages/server/src/http-webhook-handler.ts`, tested in `packages/server/src/__tests__/http-webhook-handler.test.ts`); demo wiring tracked separately |
| v1.0 | Shopify / WooCommerce plugins |

---

## Project structure

```
stellarflow-checkout/
├── packages/
│   ├── core/        # @stellarflow/core — Horizon listener, memo matching, quoting, SEP-0007
│   ├── server/      # @stellarflow/server — Express router, session manager, tx builder
│   ├── widget/      # @stellarflow/widget — vanilla JS embeddable widget
│   └── demo/        # @stellarflow/demo — reference storefront
├── .github/
│   └── workflows/   # CI: lint, typecheck, test (Node 22 matrix)
├── ARCHITECTURE.md
├── CHANGELOG.md
├── CONTRIBUTING.md
├── SECURITY.md
└── LICENSE          # MIT
```

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Security

See [SECURITY.md](SECURITY.md) for vulnerability reporting and the security design
(non-custodial invariant, XDR validation, testnet-by-default).

---

## License

[MIT](LICENSE) — Copyright (c) 2026 StellarFlow Checkout Contributors
