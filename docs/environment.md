# Environment variable reference

This page lists every environment variable read by each surface in the
StellarFlow Checkout repository. All variables are optional unless marked
**required**.

---

## Demo server (`packages/demo`)

Resolved in `packages/demo/src/config.ts` via `resolveDemoConfig(process.env)`.
The server exits at startup when a required variable is missing or invalid.

| Variable | Default | Effect |
|---|---|---|
| `MERCHANT_ADDRESS` | — | **Required.** Your Stellar G… public key. Funds go here directly; StellarFlow never holds them. The server rejects the placeholder value from `.env.example` at startup. |
| `STELLAR_NETWORK` | `testnet` | `testnet` or `mainnet`. Mainnet prints a warning at startup. |
| `NODE_ENV` | — | When set to `production`, the release-key guard returns 503 (instead of open) when `RELEASE_API_KEY` is unset. Also controls the production warning in the escrow router factory. |
| `PORT` | `3000` | HTTP port the Express server binds to. |
| `ORIGIN_DOMAIN` | — | SEP-0007 `origin_domain` emitted in checkout URIs. SEP-0007 wallets fetch `https://<ORIGIN_DOMAIN>/.well-known/stellar.toml` to validate the network passphrase; set this to a real HTTPS-reachable hostname. The demo serves the well-known file itself. The server warns at startup when this is a localhost value and `STELLAR_NETWORK=mainnet`. |
| `ESCROW_CONTRACT_ID` | — | Deployed Soroban escrow contract address (C…). When unset, all `/api/escrow/*` routes return 503. When set, must be a valid Stellar contract address or the server exits at startup. |
| `SOROBAN_RPC_URL` | Network default (`https://soroban-testnet.stellar.org` for testnet) | Soroban RPC endpoint used by the escrow router. `http://localhost` and `http://127.0.0.1` are allowed for local development; any other non-HTTPS value logs a warning when escrow is enabled. |
| `ESCROW_DEFAULT_TIMEOUT_LEDGERS` | `0` (contract default) | Default payer-refund timeout for escrow sessions when the client does not supply `timeoutLedgers`. Must be an integer in [1, 6307200]; the server exits at startup if the value is out of range. |
| `ESCROW_ALLOWED_MERCHANTS` | ? | Comma-separated allow-list of Stellar merchant public keys (`G...`) accepted by `POST /api/escrow`. When set, a request whose `merchantAddress` is not listed is rejected with `403` `MERCHANT_NOT_ALLOWED` and no session is created. Each entry is validated as a Stellar public key at startup; an empty/invalid value stops startup with a clear message. When unset, any valid merchant is accepted (backward compatible); on mainnet the server logs a startup warning when unset. |
| `ESCROW_ALLOWED_TOKENS` | ? | Comma-separated allow-list of Stellar token contract addresses (`C...`) accepted by `POST /api/escrow`. When set, a request whose `tokenContractId` is not listed is rejected with `403` `TOKEN_NOT_ALLOWED` and no session is created. Each entry is validated as a Stellar contract address at startup; an empty/invalid value stops startup with a clear message. When unset, any valid token contract is accepted (backward compatible); on mainnet the server logs a startup warning when unset. |
| `QUOTE_TTL_MS` | `180000` (3 minutes) | Quote time-to-live in milliseconds. Quotes older than this are rejected. |
| `QUOTE_USDC_MODE` | `pegged` | `pegged` — USDC is always quoted at exactly $1.00; `market` — USDC is priced from the configured price source and quote fails with `PegDriftError` when the price deviates from $1.00 by more than `QUOTE_USDC_MAX_PEG_DRIFT`. |
| `QUOTE_USDC_MAX_PEG_DRIFT` | `0.02` | Maximum tolerated `|USDC market price − $1.00|` in dollars before market mode refuses to quote. Only active when `QUOTE_USDC_MODE=market`. |
| `SESSIONS_API_KEY` | — | Bearer token required on `GET /api/sessions`. Leave unset to keep the endpoint open (development only). |
| `CORS_ORIGIN` | (same-origin) | Allowed `Access-Control-Allow-Origin` value. Unset means same-origin; set to `*` or a specific origin for cross-origin widget deployments. |
| `CURSOR_FILE` | `./horizon-cursor.txt` relative to the demo package | Path where the Horizon SSE paging token is persisted across restarts. Point to a persistent volume in production (e.g. `/var/data/horizon-cursor.txt` on Render). |
| `SESSION_STORE` | `memory` | `memory` — in-memory store, lost on restart (development only); `sqlite` — persistent SQLite backed by `SQLITE_DB_PATH`. |
| `SQLITE_DB_PATH` | `./stellarflow-sessions.db` | SQLite database file path. Used when `SESSION_STORE=sqlite` or `ESCROW_SESSION_STORE=sqlite`. The classic session store, idempotency store, and escrow session store all share this file. File databases are opened with `PRAGMA journal_mode = WAL`, `synchronous = NORMAL`, and `busy_timeout = 5000`. WAL mode allows multiple read connections to coexist with one writer; `busy_timeout = 5000` retries for up to 5 seconds before returning `SQLITE_BUSY`. These pragmas are skipped for `:memory:` databases. |
| `ESCROW_SESSION_STORE` | `memory` | Backend for escrow checkout sessions. `memory` — in-process store, lost on restart (on-chain escrow records are unaffected, but the server can no longer validate submits or settle those sessions); `sqlite` — persistent `SqliteEscrowSessionStore` backed by `SQLITE_DB_PATH`, so escrow sessions survive a server restart. Unknown values fall back to `memory`, mirroring `SESSION_STORE`. |
| `PRICE_SOURCE` | `coingecko` | `coingecko` — CoinGecko free API (no config needed); `reflector` — Reflector on-chain oracle (requires `REFLECTOR_CONTRACT_ID`). |
| `REFLECTOR_CONTRACT_ID` | — | Required when `PRICE_SOURCE=reflector`. Deployed Reflector oracle contract address (C…). Mainnet ReflectorPulse: `CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN`. |
| `REFLECTOR_RPC_URL` | Falls back to `SOROBAN_RPC_URL`, then to the network default | Soroban RPC endpoint used by `ReflectorPriceSource`. |
| `SESSION_SWEEP_INTERVAL_MS` | `60000` (60 seconds) | How often the server sweeps for `pending` and `submitting` sessions that have passed their `expiresAt` and transitions them to `expired`. |
| `WEBHOOK_URL` | — | Full URL of your webhook receiver. When set alongside `WEBHOOK_SECRET`, the demo delivers `payment.confirmed`, `payment.overpaid`, `payment.underpayment`, and `payment.review_required` events over HTTP as well as logging them to the console. |
| `WEBHOOK_SECRET` | — | HMAC-SHA256 signing secret for HTTP webhook payloads. Verify the `X-StellarFlow-Signature` header on your server. Required when `WEBHOOK_URL` is set. |
| `RELEASE_API_KEY` | — | Bearer token required on `POST /api/escrow/:id/release` and `POST /api/escrow/:id/release/submit`. The escrow router factory (`createEscrowRouterFromEnv`) reads this directly from the environment; the demo no longer passes it explicitly. When unset in `NODE_ENV=production`, those endpoints return 503. |

---

### Idempotency store pruning

`SqliteIdempotencyStore` accumulates one row per processed transaction hash and
does not prune automatically. Call `store.prune(olderThanMs)` from a
maintenance job or scheduled task to delete rows whose `seen_at` is older than
`olderThanMs` milliseconds ago.

**The retention window you pass must exceed the longest window over which your
Horizon cursor might replay transactions.** If the cursor can replay up to 48
hours of history, pass at least `172_800_000` (48 × 60 × 60 × 1000) ms. Pruning
rows that are still within the cursor replay window breaks the idempotency
guarantee and may cause the same payment to be processed twice.

Rows with a `NULL` `seen_at` (inserted by an older version of the store before
this column existed) are never pruned — they are kept indefinitely to avoid
re-processing transactions whose timestamp is unknown.

---

## Escrow router / factory (`packages/server`)

The `createEscrowRouterFromEnv` factory in
`packages/server/src/escrow-router.ts` reads these variables directly (in
addition to what the demo config resolves above):

| Variable | Default | Effect |
|---|---|---|
| `ESCROW_CONTRACT_ID` | — | Deployed escrow contract address (C…). When unset, all escrow routes return 503. |
| `SOROBAN_RPC_URL` | Network default | Soroban RPC endpoint. Falls back to `SOROBAN_RPC_URLS[network]` from `@stellarflow/core`. |
| `ESCROW_DEFAULT_TIMEOUT_LEDGERS` | `0` | Forwarded as `defaultTimeoutLedgers` to `createEscrowRouter`. Must be an integer in [1, 6307200]. |
| `RELEASE_API_KEY` | — | Release-endpoint bearer token. Used by `requireReleaseAuth` via the resolved key: an explicitly passed `releaseApiKey` argument takes precedence, then this variable, then unset (open in dev, 503 in production). |
| `NODE_ENV` | — | When `production`, an unresolved release key causes a startup warning and all release/refund endpoints return 503. |

---

## Quote service (`packages/core`)

`PriceQuoteService` and `QuoteService` in `packages/core/src/price-quote.ts` are
configured through options objects, not environment variables. The demo server
wires these options from the config values above (`QUOTE_TTL_MS`,
`QUOTE_USDC_MODE`, `QUOTE_USDC_MAX_PEG_DRIFT`, `PRICE_SOURCE`,
`REFLECTOR_CONTRACT_ID`, `REFLECTOR_RPC_URL`).

---

## Escrow testnet demo script (`scripts/escrow-testnet-demo.ts`)

The end-to-end proof script reads these variables at the top of the file:

| Variable | Default | Effect |
|---|---|---|
| `SERVER_URL` | `http://localhost:3000` | Base URL of the running demo server to send HTTP requests to. |
| `RELEASE_API_KEY` | `""` (empty — open) | Bearer token passed to `/api/escrow/:id/release` and `/api/escrow/:id/release/submit`. Leave empty when the server has no release key configured. |
| `SOROBAN_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban RPC endpoint used directly for `getLatestLedger` polling (Order C) and `getEvents` inspection. |
| `TOKEN_CONTRACT_ID` | Native XLM SAC on testnet (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`) | SAC token contract used for the test deposit. Override for USDC or another SAC. |
| `ESCROW_CONTRACT_ID` | — | **Required** at runtime. The deployed escrow contract address (C…). The script does not start the server — set this to match the contract the running demo server was configured with. |
| `PAYER_TIMEOUT_LEDGERS` | `20` (hardcoded) | Ledger timeout for Order C (payer-refund path). 20 ledgers ≈ 100 seconds at ~5 s/ledger. This is a source-code constant, not an environment variable. |

---

## Missing from `packages/demo/.env.example`

The example file documents the demo server's variables. It does not list the
proof script's `SERVER_URL`, `TOKEN_CONTRACT_ID`, or `ESCROW_CONTRACT_ID` (the
script-specific ones) because those are only needed when running the testnet
proof directly. See [docs/testnet-proof.md](testnet-proof.md) for the proof
procedure and the variables it requires.
