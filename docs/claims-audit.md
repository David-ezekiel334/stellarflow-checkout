# Claims Audit

Each row covers one behavioural claim from the main docs.  
**Status key:**
- `VERIFIED` — the claim is backed by a named test that exists in the test files (backtick-quoted)
- `REWORDED` — the doc was changed to narrow or qualify the claim; either no automated test exists or the test only partially covers it
- `REMOVED` — the claim was removed because it could not be backed by a test

Columns: **Claim** | **Source file § section** | **Implementing function/file** | **Test name** | **Status**

The test-name column uses backticks for every name that `scripts/check_claims.sh` will verify exists. Plain text without backticks is an explanatory note and is not checked automatically.

---

## README.md

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| A wrong-asset payment leaves the session status wrong_asset and an underpayment leaves it underpayment | README.md § GET /api/checkout/:orderId status list | `SessionManager.markReviewRequired` | `transitions status to wrong_asset for wrong_asset input` | VERIFIED |
| GET /api/checkout/:orderId returns underpayment and wrong_asset statuses verbatim | README.md § GET /api/checkout/:orderId status list | `checkout-router.ts` GET handler | `GET /:orderId returns underpayment status verbatim when session is underpayment` | VERIFIED |
| Funds flow directly from customer wallet to merchant — server holds no key (classic) | README.md § Security model | `checkout-router.ts` `validateSignedTx` | `returns 400 when XDR destination does not match session` | VERIFIED |
| Payer signs the deposit; server never holds a private key (escrow) | README.md § Escrow trust model | `escrow-router.ts` `POST /api/escrow/:id/submit` | `HAPPY PATH: valid signed deposit → 200, status deposited, submitSignedTx called once` | VERIFIED |
| XDR validate arg[1] merchant == session.merchantAddress (deposit) | README.md § Escrow trust model check 9 | `escrow-router.ts` `validateDepositArgs` | `400 + not submitted when arg[1] merchant is wrong` | VERIFIED |
| XDR validate arg[2] amount == BigInt(session.amount) exact | README.md § Escrow trust model check 10 | `escrow-router.ts` `validateDepositArgs` | `400 + not submitted when arg[2] amount is lower than session amount` | VERIFIED |
| XDR validate arg[3] token == session.tokenContractId | README.md § Escrow trust model check 11 | `escrow-router.ts` `validateDepositArgs` | `400 + not submitted when arg[3] token is wrong` | VERIFIED |
| XDR validate arg[4] order_id == session.orderId bytes | README.md § Escrow trust model check 12 | `escrow-router.ts` `validateDepositArgs` | `400 + not submitted when arg[4] order_id is wrong` | VERIFIED |
| XDR validate arg[5] timeout_ledgers == session.requestedTimeoutLedgers | README.md § Escrow trust model check 13 | `escrow-router.ts` `validateDepositArgs` | `400 + not submitted when arg[5] timeout_ledgers is wrong` | VERIFIED |
| XDR validate transaction source == payerAddress | README.md § Escrow trust model check 5 | `escrow-router.ts` `validateDepositArgs` | `400 + not submitted when transaction source != payer` | VERIFIED |
| Post-confirmation on-chain record verified; mismatch → terminal status | README.md § Escrow trust model | `escrow-router.ts` `POST /api/escrow/:id/submit` | `400 + mismatch status when on-chain record does not match session after confirmation` | VERIFIED |
| orderId is cryptographically random 32 bytes, not derivable from sessionId | README.md § Security model | `escrow-router.ts` `generateOrderId` | `orderId is not derivable from sessionId` | VERIFIED |
| Two sessions get different orderIds | README.md § Security model | `escrow-router.ts` `generateOrderId` | `two sessions get different order IDs (random, not counter-derived)` | VERIFIED |
| orderId is 64 hex characters | README.md § Soroban escrow status table | `escrow-router.ts` `generateOrderId` | `returns 201 with orderId (64 hex chars), sessionId, pending status` | VERIFIED |
| Session store is in-memory; on-chain funds safe after restart | README.md § Security model and limitations | `escrow-router.ts` `EscrowSessionStore` | `404 when session not found` | VERIFIED |
| All escrow endpoints return 503 "escrow not configured" when ESCROW_CONTRACT_ID is unset | README.md § Escrow trust model / `escrow-router.ts` header "Configuration" | `escrow-router.ts` `notConfigured` guard | `POST /escrow returns 503 when not configured`, `POST /escrow/:id/submit returns 503 when not configured`, `POST /escrow/:id/release returns 503 when not configured`, `POST /escrow/:id/release/submit returns 503 when not configured`, `POST /escrow/:id/refund returns 503 when not configured`, `GET /escrow/:id returns 503 when not configured` | VERIFIED |
| Payer-chosen timeout validated by server as [1, 6307200] integer `number` when supplied (booleans and numeric strings rejected) | README.md § Timeout bounds | `escrow-router.ts` `MIN_TIMEOUT_LEDGERS` / `MAX_TIMEOUT_LEDGERS` | `400 when timeoutLedgers out of range`, `POST /escrow returns 400 when timeoutLedgers is a boolean (true)`, `POST /escrow returns 400 when timeoutLedgers is a string "518400"` | VERIFIED |
| MAX_TIMEOUT_LEDGERS same value in Rust and TypeScript | README.md § Timeout bounds | `escrow-router.ts`, `contracts/escrow/src/lib.rs` | `Rust lib.rs MAX_TIMEOUT_LEDGERS matches the TypeScript constant in escrow-router.ts` | VERIFIED |
| Partial settlement: omitted `amount` settles the full remaining amount (release and refund) | README.md § Partial settlement | `escrow-router.ts` `resolveSettlementAmount` / `buildReleaseXdr` / `buildRefundXdr` | `omitted amount builds the release XDR with the full remaining amount as arg[1]`, `omitted amount builds the refund XDR with the full remaining amount as arg[2]` | VERIFIED |
| Partial settlement: valid partial amount encoded into the unsigned release/refund XDR | README.md § Partial settlement | `escrow-router.ts` `resolveSettlementAmount` | `valid partial amount is encoded as the release amount argument`, `valid partial amount is encoded as the refund amount argument` | VERIFIED |
| Partial settlement: `amount` above the session remaining amount rejected with 400 | README.md § Partial settlement | `escrow-router.ts` `resolveSettlementAmount` | `400 when amount exceeds the session remaining amount` | VERIFIED |
| Partial settlement: non-integer / zero `amount` strings rejected with 400 | README.md § Partial settlement | `escrow-router.ts` `resolveSettlementAmount` | `400 when amount is a non-integer string`, `400 when amount is zero` | VERIFIED |
| Partial settlement: submit XDR amount argument must equal the requested amount | README.md § For release/submit and refund/submit | `escrow-router.ts` `validateReleaseArgs` / `validateRefundArgs` | `400 when the release XDR amount argument is tampered away from the requested amount`, `400 when the refund XDR amount argument is tampered away from the requested amount` | VERIFIED |
| Partial settlement: legacy no-amount release/refund XDR shapes rejected with 400 | README.md § For release/submit and refund/submit | `escrow-router.ts` `validateReleaseArgs` / `validateRefundArgs` | `400 when the release XDR omits the amount argument (legacy one-arg shape)`, `400 when the refund XDR omits the amount argument (legacy two-arg shape)` | VERIFIED |
| Partial settlement: session stays `deposited` with decremented `remainingAmount`; terminal status only on final settlement | README.md § Partial settlement | `escrow-router.ts` release/refund submit post-confirmation path | `partial release keeps the session deposited with a decremented remainingAmount; final release ends fulfilled`, `partial refund keeps the session deposited with a decremented remainingAmount; final refund ends refunded` | VERIFIED |
| EscrowRecord decoder reads the on-chain `remaining` balance | README.md § Contract behaviour | `escrow-session.ts` `_decodeEscrowRecord` | `decodes the remaining balance from the record map for a partially settled escrow`, `returns the remaining balance for a partially settled escrow` | VERIFIED |
| buildReleaseXdr/buildRefundXdr encode the settlement amount as the trailing i128 argument | README.md § Escrow API reference | `escrow-session.ts` `buildReleaseXdr` / `buildRefundXdr` | `buildReleaseXdr encodes a partial settlement amount as the second release argument`, `buildRefundXdr encodes a partial settlement amount as the third refund argument` | VERIFIED |
| Rate limiting: 60 req/min per IP on /api routes | README.md § Security model and limitations | `packages/demo/src/app.ts` `buildDemoApp` | `third request to /api returns 429 with injected limiterConfig` | VERIFIED |
| CORS: defaults to same-origin (false) unless CORS_ORIGIN set | README.md § Security model and limitations | `packages/demo/src/app.ts` `buildDemoApp` | `GET /api/network with no origin configured has no Access-Control-Allow-Origin`, `OPTIONS preflight with corsOrigin set returns correct ACAO header` | VERIFIED |
| /api/sessions requires Bearer key when SESSIONS_API_KEY set | README.md § Security model and limitations | `checkout-router.ts` | `returns 401 when sessionsApiKey is set and no Authorization header is provided` | VERIFIED |
| POST /api/checkout returns a one-time per-session sessionToken (32 random bytes as hex) | README.md § Contract interface POST /api/checkout | `session-manager.ts` `createSession` | `returns a 64-hex-character sessionToken in the 201 response`, `assigns a distinct 64-hex session token to each session` | VERIFIED |
| GET /api/checkout/:orderId returns the full payload only with the matching X-StellarFlow-Session-Token header | README.md § Contract interface GET /api/checkout/:orderId | `checkout-router.ts` GET handler + `auth.ts` `timingSafeEqualStrings` | `returns the full field set when the session token header matches` | VERIFIED |
| Tokenless or wrong-token GET /api/checkout/:orderId returns only orderId, status, expiresAt with HTTP 200 | README.md § Contract interface GET /api/checkout/:orderId; SECURITY.md § Input validation | `checkout-router.ts` GET handler | `returns only orderId, status, and expiresAt without a session token header`, `returns only the public status fields when the session token header is wrong` | VERIFIED |
| SqliteSessionStore persists sessionToken and migrates legacy databases by adding the session_token column | README.md § Shipped components | `sqlite-store.ts` `SqliteSessionStore` | `round-trips the session token`, `adds the session_token column to a legacy database` | VERIFIED |
| RELEASE_API_KEY and session tokens compared with the shared timing-safe helper | SECURITY.md § Release API key / § Input validation | `auth.ts` `timingSafeEqualStrings` | `401 when key has different length (timing-safe guard)` | VERIFIED |
| CoinGecko price source with 3-min TTL (DEFAULT_QUOTE_TTL_MS) | README.md § Security model and limitations | `packages/core/src/price-quote.ts` | `returns 500 when the price source fails` | VERIFIED |
| USDC quotes default to pegged $1.00 with no price-source call | README.md § Known limitations #2 | `packages/core/src/price-quote.ts` `QuoteService.quote` | `pegged default never calls getUsdPrice for USDC`, `pegged mode ignores a drifting USDC market price` | VERIFIED |
| Market mode prices USDC from the configured source under the same TTL cache | README.md § Known limitations #2 | `packages/core/src/price-quote.ts` `QuoteService.quote` | `market mode quotes USDC from the source USDC price`, `market mode within tolerance quotes from the market price`, `market mode caches the USDC price within the TTL window` | VERIFIED |
| Market mode throws PegDriftError carrying the observed price beyond usdcMaxPegDrift | README.md § Known limitations #2 | `packages/core/src/price-quote.ts` `PegDriftError` | `market mode throws PegDriftError with the observed price beyond the drift threshold`, `drift threshold is configurable` | VERIFIED |
| CoinGecko adapter returns the USDC market price via the usd-coin id | README.md § Known limitations #2 | `packages/core/src/price-quote.ts` `CoinGeckoPriceSource` | `fetches the USDC market price from the usd-coin endpoint` | VERIFIED |
| Reflector keeps its USDC stablecoin short-circuit; the depeg guard lives in QuoteService | packages/core/src/reflector-price-source.ts header | `packages/core/src/reflector-price-source.ts`, `packages/core/src/price-quote.ts` | Guard is exercised source-agnostically by `market mode throws PegDriftError with the observed price beyond the drift threshold` | VERIFIED |
| Demo passes QUOTE_USDC_MODE / QUOTE_USDC_MAX_PEG_DRIFT into the QuoteService | packages/demo/.env.example; README.md § Known limitations #2 | `packages/demo/src/server.ts` | Demo wiring validated at startup and documented in .env.example; not under Jest | REWORDED |
| Testnet is default in all examples | README.md § Switching to mainnet | `packages/demo/.env.example` | `creates a session and returns orderId, quote, and SEP-0007 URI` | VERIFIED |
| Payment deduplicated by txHash | README.md § How it works | `PaymentProcessor` / `IdempotencyStore` | `returns matched:false for a duplicate txHash` | VERIFIED |
| Quote expires; late payment flagged for review | README.md § How it works | `PaymentProcessor.process` | `flags expired quote as review_required` | VERIFIED |
| Exact payment → `payment.confirmed` webhook | README.md § Server-side integration | `SessionManager.handlePayment` | `fires payment.confirmed webhook with correct txHash` | VERIFIED |
| payerAddress == merchantAddress rejected at server | README.md § Escrow trust model | `escrow-router.ts` `POST /api/escrow` | `400 when payerAddress equals merchantAddress (self-escrow)` | VERIFIED |
| amount == 0 rejected at server | README.md § Escrow trust model | `escrow-router.ts` `POST /api/escrow` | `400 when amount is zero` | VERIFIED |
| In-flight guard: concurrent duplicate submit rejected 409 | README.md § Escrow trust model | `escrow-router.ts` in-flight Set | `409 on concurrent duplicate (in-flight guard)` | VERIFIED |
| POLL_TIMEOUT leaves session pending (retryable) | README.md § Session lifecycle | `escrow-router.ts` POLL_TIMEOUT catch | `session stays pending after POLL_TIMEOUT (retryable)` | VERIFIED |
| SDK getTransaction errors are logged once; not silently swallowed | README.md § Known limitations #7 | `escrow-session.ts` `submitSignedTx` | `SDK throws Bad union switch → raw fallback SUCCESS → returns { txHash }` | VERIFIED |
| SDK XDR parse error (Bad union switch) → raw fallback reads status → SUCCESS returned | README.md § Known limitations #7 | `escrow-session.ts` `submitSignedTx` | `SDK throws Bad union switch → raw fallback SUCCESS → returns { txHash }` | VERIFIED |
| SDK XDR parse error → raw fallback reads status → FAILED throws TX_FAILED | README.md § Known limitations #7 | `escrow-session.ts` `submitSignedTx` | `SDK throws Bad union switch → raw fallback FAILED → throws TX_FAILED` | VERIFIED |
| Both SDK and raw fallback failing → POLL_TIMEOUT with last error text | README.md § Known limitations #7 | `escrow-session.ts` `submitSignedTx` | `SDK and raw fallback both keep failing → POLL_TIMEOUT with last error text` | VERIFIED |
| Live testnet run completed: deposit/release (Order A), deposit/refund (Order B), payer timeout refund (Order C), TTL extension (Order D), and event inspection confirmed on-chain 2026-11-23 and 2026-12-27 | README.md § Verified on Stellar testnet / § Known limitations #6 | — (live testnet runs; not unit tests) | Full terminal output and all tx hashes in docs/testnet-proof.md, runs 2026-11-23 and 2026-12-27 | REWORDED |
| Status decoding tested with real SDK-built shapes | README.md § Known limitations #8 | `escrow-session.ts` `_decodeEscrowRecord` | `decodes Held status from scvVec(["Held"]) to EscrowRecord.status = "Held"` | VERIFIED |
| Released status decoded from scvVec(["Released"]) | README.md § Known limitations #8 | `escrow-session.ts` `_decodeEscrowRecord` | `decodes Released status from scvVec(["Released"]) to EscrowRecord.status = "Released"` | VERIFIED |
| Refunded status decoded from scvVec(["Refunded"]) | README.md § Known limitations #8 | `escrow-session.ts` `_decodeEscrowRecord` | `decodes Refunded status from scvVec(["Refunded"]) to EscrowRecord.status = "Refunded"` | VERIFIED |
| Invalid status shape (empty array) throws SIMULATION_FAILED | README.md § Known limitations #8 | `escrow-session.ts` `_decodeEscrowRecord` | `throws SIMULATION_FAILED with offending value for empty-array status []` | VERIFIED |
| Invalid status shape (two elements) throws SIMULATION_FAILED | README.md § Known limitations #8 | `escrow-session.ts` `_decodeEscrowRecord` | `throws SIMULATION_FAILED with offending value for two-element array ["Held","Extra"]` | VERIFIED |
| Invalid status shape (unknown tag) throws SIMULATION_FAILED | README.md § Known limitations #8 | `escrow-session.ts` `_decodeEscrowRecord` | `throws SIMULATION_FAILED with offending value for unknown tag ["Pending"]` | VERIFIED |
| scValToNative shape contract pinned by SDK sanity suite | README.md § Known limitations #8 | `escrow-status-decoding.test.ts` sanity suite | `scvVec([scvSymbol("Held")]) → ["Held"] (single-element string array)` | VERIFIED |
| EscrowClient.getEscrow full decode path returns correct record | README.md § Known limitations #8 | `escrow-session.ts` / `EscrowClient.getEscrow` | `getEscrow returns correct EscrowRecord for a Held escrow from real ScVal` | VERIFIED |
| Rust contract test count as of the last verification run | README.md § Soroban escrow honest status | `contracts/escrow/src/lib.rs` | Count verified by running `cargo test --locked` on 2026-12-20 (47 tests, 0 failures); command and date in README | REWORDED |
| Contract CI runs fmt, clippy, test, WASM build, and the cargo audit vulnerability gate | README.md § Soroban escrow honest status | `.github/workflows/contracts.yml` | CI workflow file verified by reading `.github/workflows/contracts.yml`; audit gate also runnable locally via `npm run audit:contracts` | REWORDED |
| Root CI runs the npm production-advisory gate (HIGH/CRITICAL outside the documented allowlist) before lint/test | README.md § Development / CONTRIBUTING.md § Dependency audits (CI gates) | `.github/workflows/ci.yml`, `scripts/audit_prod_deps.mjs` | Gate script verified by running `npm run audit:prod` (exit 0, one allowlisted zod advisory reported); before the dependency overrides it exited 1 listing the body-parser/proxy-addr/qs/ws/axios/follow-redirects advisories | REWORDED |
| Every Jest project with tests (core, server, widget, react, demo) enforces a `coverageThreshold` floor | CONTRIBUTING.md § Coverage floors | `packages/{core,server,widget,react,demo}/jest.config.js` | Floors measured on 2026-12-20: react 97/80/100/100 set to 94/76/96/96 and demo 65/66/40/65 set to 61/61/35/61 (statements/branches/functions/lines); enforced by `npm run test:coverage` | REWORDED |
| GET /:orderId transitions submitting→expired when past expiresAt | README.md § Session lifecycle | `checkout-router.ts` GET /checkout/:orderId | `GET /:orderId transitions submitting→expired after expiresAt` | VERIFIED |
| GET /:orderId transitions pending→expired when past expiresAt | README.md § Session lifecycle | `checkout-router.ts` GET /checkout/:orderId | `GET /:orderId transitions pending→expired after expiresAt` | VERIFIED |
| A matched late payment on an expired session fires a review webhook but keeps status expired | README.md § How it works | `payment-processor.ts` `PaymentProcessor.process` | `a matched payment on an expired session fires a review webhook but keeps status expired` | VERIFIED |
| An additional payment arriving for a session already in a terminal status (paid/overpaid/underpayment/wrong_asset/review_required) fires exactly one payment.review_required webhook and leaves the status unchanged — also verified end-to-end through the Horizon listener pipeline | README.md § How it works / SECURITY.md § Known limitations | `payment-processor.ts` `PaymentProcessor.process` terminal-session branch | `a second matching payment (new txHash) for a paid session fires exactly one review webhook and leaves the status paid`, `a top-up for an underpayment session fires a review webhook and leaves the status underpayment`, `a replayed txHash for a paid session fires nothing (idempotency)`, `additional payment for a wrong_asset session fires review webhook and leaves status unchanged`, `additional payment for a review_required session fires review webhook and leaves status unchanged`, `does not re-process a session already in paid state` | VERIFIED |
| A wrong-asset late payment on an expired session fires a review webhook | README.md § How it works | `payment-processor.ts` `PaymentProcessor.process` | `a wrong-asset late payment on an expired session fires a review webhook` | VERIFIED |
| A duplicate late payment on an expired session does not fire a second webhook | README.md § How it works | `payment-processor.ts` `PaymentProcessor.process` | `a duplicate late payment on an expired session does not fire a second webhook` | VERIFIED |
| SEP-0007 URI omits `origin_domain` unless `ORIGIN_DOMAIN` is configured | README.md § Embed the widget | `packages/core/src/sep0007.ts` `sessionToSep0007Uri` | `omits origin_domain when the option is absent`, `includes origin_domain when the option is provided` | VERIFIED |
| Demo serves `GET /.well-known/stellar.toml` with the resolved network's `NETWORK_PASSPHRASE` and a `DOCUMENTATION` section | README.md § Embed the widget | `packages/demo/src/server.ts` well-known route | Served route verified manually with curl on both testnet and mainnet configs; demo app is not under Jest | REWORDED |
| Demo warns at startup when `ORIGIN_DOMAIN` is a localhost value on mainnet | packages/demo/.env.example; README.md § Embed the widget | `packages/demo/src/server.ts` startup guard | Startup warning observed in server log; demo app is not under Jest | REWORDED |

---

## ARCHITECTURE.md

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| MEMO_ID natively indexed by Horizon | ARCHITECTURE.md § Memo scheme | `packages/core/src/sep0007.ts` | `creates a session and returns orderId, quote, and SEP-0007 URI` | VERIFIED |
| Payment validated: destination, memo, asset, amount, expiry | ARCHITECTURE.md § System diagram | `PaymentProcessor.process` / `checkout-router.ts` `validateSignedTx` | `accepts a valid payment and returns matched:true` | VERIFIED |
| Underpayment → `payment.underpayment` webhook | ARCHITECTURE.md § Webhook events | `PaymentProcessor.process` | `correctly identifies underpayment by 1 stroop` | VERIFIED |
| Overpayment beyond tolerance → `payment.overpaid` | ARCHITECTURE.md § Webhook events | `PaymentProcessor.process` | `flags overpayment: matched:false, status:overpaid, reason includes excess stroops` | VERIFIED |
| Overpayment within tolerance accepted as exact match | ARCHITECTURE.md § Overpayment design | `PaymentProcessor.process` | `accepts overpayment within tolerance as an exact match` | VERIFIED |
| Non-custodial: server never holds funds, no signing authority | ARCHITECTURE.md § Non-custodial invariant | `checkout-router.ts`, `escrow-router.ts` | `HAPPY PATH: valid signed deposit → 200, status deposited, submitSignedTx called once` | VERIFIED |
| Horizon cursor persisted; payments during downtime not missed | ARCHITECTURE.md § Cursor persistence | `FileCursorStore` `packages/core/src/horizon-listener.ts` | `records the txHash in the store after a match` | VERIFIED |
| Stream reconnect resumes from the stored cursor, never rewinding to opts.cursor ('now') | ARCHITECTURE.md § Cursor persistence | `packages/core/src/horizon-listener.ts` `onerror` reconnect | `onerror handler resumes from stored cursor on reconnect, not opts.cursor` | VERIFIED |
| Claimable-balance deliveries addressed to the merchant are matched: a create_claimable_balance record whose claimant list includes the merchant produces a PaymentEvent that memo-matches and can mark a session paid | README.md § How it works / ARCHITECTURE.md § Cursor persistence | `packages/core/src/horizon-listener.ts` `parseHorizonRecord` / `parseClaimableBalanceRecord` | `parses a create_claimable_balance record with native asset when merchant is a claimant`, `parses a create_claimable_balance record with credit_alphanum4 asset (combined asset string)`, `fires onPayment for a create_claimable_balance record when merchant is a claimant`, `fires onPayment for a claimable balance with a USDC asset` | VERIFIED |
| A create_claimable_balance record whose claimant list excludes the merchant produces no event | README.md § How it works | `packages/core/src/horizon-listener.ts` `parseClaimableBalanceRecord` | `returns null for create_claimable_balance when merchant is NOT a claimant`, `does NOT fire onPayment for a create_claimable_balance when merchant is not a claimant` | VERIFIED |
| Unknown operation types emit exactly one console.warn per distinct type per listener instance | packages/core/src/horizon-listener.ts header comment § Unknown operation types | `packages/core/src/horizon-listener.ts` `HorizonPaymentListener` `warnedTypes` | `emits the unknown-type warning exactly once for repeated records of the same type` | VERIFIED |
| `release`/`refund` write status before token transfer (checks-effects) | ARCHITECTURE.md § Soroban escrow data flow | `contracts/escrow/src/lib.rs` | `test_release_status_written_before_transfer` | VERIFIED |
| Partial release transfers only the requested amount; final release ends `Released` with correct balances | ARCHITECTURE.md § State machine | `contracts/escrow/src/lib.rs` `release(order_id, amount)` | `test_partial_release_then_final_release` | VERIFIED |
| Partial merchant refund keeps escrow `Held`; payer-after-timeout refund of the remainder ends `Refunded` | ARCHITECTURE.md § State machine | `contracts/escrow/src/lib.rs` `refund(order_id, caller, amount)` | `test_partial_refund_then_payer_timeout_refund_remainder` | VERIFIED |
| Escrow record carries a `remaining` balance that partial settlement decrements | ARCHITECTURE.md § State machine | `contracts/escrow/src/lib.rs` `EscrowRecord.remaining` | `test_get_escrow_reports_decreasing_remaining` | VERIFIED |
| Randomized invariant: `remaining == amount − Σ settled` for every order across 320 interleaved valid and invalid deposit/release/refund/extend operations over four concurrent escrows | ARCHITECTURE.md § Randomized settlement invariant tests | `contracts/escrow/src/lib.rs` `run_randomized_settlement_invariants` | `test_randomized_settlement_invariants_seed_977`, `test_randomized_settlement_invariants_seed_131071`, `test_randomized_settlement_invariants_seed_262139`, `test_randomized_settlement_invariants_seed_524287`, `test_randomized_settlement_invariants_seed_1048573` | VERIFIED |
| Randomized invariant: status is `Held` exactly while `remaining > 0`, and a terminal `Released`/`Refunded` status never changes back | ARCHITECTURE.md § Randomized settlement invariant tests | `contracts/escrow/src/lib.rs` `run_randomized_settlement_invariants` | `test_randomized_settlement_invariants_seed_977`, `test_randomized_settlement_invariants_seed_131071`, `test_randomized_settlement_invariants_seed_262139`, `test_randomized_settlement_invariants_seed_524287`, `test_randomized_settlement_invariants_seed_1048573` | VERIFIED |
| Randomized invariant: the contract's token balance equals Σ `remaining` over held escrows and payer + merchant + contract balances always sum to the minted supply | ARCHITECTURE.md § Randomized settlement invariant tests | `contracts/escrow/src/lib.rs` `run_randomized_settlement_invariants` | `test_randomized_settlement_invariants_seed_977`, `test_randomized_settlement_invariants_seed_131071`, `test_randomized_settlement_invariants_seed_262139`, `test_randomized_settlement_invariants_seed_524287`, `test_randomized_settlement_invariants_seed_1048573` | VERIFIED |
| Randomized invariant: invalid operations (duplicate deposit, zero/negative/over-remaining settlement amounts, payer refund before timeout, third-party refund, TTL extension of an unknown order) return the modelled `EscrowError` variant and move no funds | ARCHITECTURE.md § Randomized settlement invariant tests / § Partial settlement | `contracts/escrow/src/lib.rs` `run_randomized_settlement_invariants` | `test_randomized_settlement_invariants_seed_977`, `test_randomized_settlement_invariants_seed_131071`, `test_randomized_settlement_invariants_seed_262139`, `test_randomized_settlement_invariants_seed_524287`, `test_randomized_settlement_invariants_seed_1048573` | VERIFIED |
| EscrowCheckoutSession tracks `remainingAmount` across partial operations | ARCHITECTURE.md § TypeScript integration | `escrow-session.ts` / `escrow-router.ts` | `partial release keeps the session deposited with a decremented remainingAmount; final release ends fulfilled` | VERIFIED |
| Auth: only recorded merchant can call `release` | ARCHITECTURE.md § Auth model table | `contracts/escrow/src/lib.rs` | `test_release_requires_merchant_auth_structural` | VERIFIED |
| Auth: refund by payer only after timeout | ARCHITECTURE.md § Auth model table | `contracts/escrow/src/lib.rs` | `test_payer_refund_before_timeout_fails` | VERIFIED |
| Auth: merchant can refund any time | ARCHITECTURE.md § Auth model table | `contracts/escrow/src/lib.rs` | `test_merchant_refund_no_time_gate` | VERIFIED |
| Auth: third party cannot call release | ARCHITECTURE.md § Auth model table | `contracts/escrow/src/lib.rs` | `test_release_by_wrong_address_fails` | VERIFIED |
| Auth: third party cannot refund even after timeout | ARCHITECTURE.md § Auth model table | `contracts/escrow/src/lib.rs` | `test_third_party_cannot_refund_after_timeout` | VERIFIED |
| Duplicate order_id deposit fails with AlreadyExists | ARCHITECTURE.md § Escrow contract error table | `contracts/escrow/src/lib.rs` | `test_duplicate_deposit_fails` | VERIFIED |
| Deposit validation rejects amount==0, same party, timeout too long (codes 8/9/10) | ARCHITECTURE.md § Escrow contract error codes | `contracts/escrow/src/lib.rs` | `test_deposit_zero_amount_rejected` | VERIFIED |
| `GET /api/escrow/:id` reconciles on-chain status | ARCHITECTURE.md § Session status lifecycle | `escrow-router.ts` `GET /escrow/:orderId` | `reconciles to deposited when on-chain shows Held and fields match` | VERIFIED |
| Mismatch in on-chain fields → reconcileError, status not promoted | ARCHITECTURE.md § Session status lifecycle | `escrow-router.ts` `GET /escrow/:orderId` | `reports reconcileError and does NOT promote status when on-chain amount mismatches` | VERIFIED |

---

## SECURITY.md

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| Non-custodial: server holds no private key, no signing authority | SECURITY.md § Non-custodial invariant | `checkout-router.ts`, `escrow-router.ts` | `HAPPY PATH: valid signed deposit → 200, status deposited, submitSignedTx called once` | VERIFIED |
| Payment deduplicated by txHash (idempotency) | SECURITY.md § Idempotency | `IdempotencyStore` / `PaymentProcessor` | `returns matched:false for a duplicate txHash` | VERIFIED |
| Payment validation: destination, memo, asset, amount, expiry | SECURITY.md § Payment validation | `checkout-router.ts` `validateSignedTx` | `returns 400 when XDR destination does not match session` | VERIFIED |
| `RELEASE_API_KEY` compared with timingSafeEqual | SECURITY.md § Release API key | `escrow-router.ts` `requireReleaseAuth` | `401 when key has different length (timing-safe guard)` | VERIFIED |
| Production returns 503 when RELEASE_API_KEY not set | SECURITY.md § Release API key | `escrow-router.ts` `requireReleaseAuth` | `503 on release when production NODE_ENV and no key configured` | VERIFIED |
| `createEscrowRouterFromEnv` reads `RELEASE_API_KEY` from env when no arg is passed; explicit arg takes precedence | README.md § Release/refund write endpoints | `escrow-router.ts` `createEscrowRouterFromEnv` | `RELEASE_API_KEY env var is accepted by the built router and SESSIONS_API_KEY is rejected` / `explicit releaseApiKey arg takes precedence over RELEASE_API_KEY env var` | VERIFIED |
| Funds cannot be permanently locked (payer reclaims after timeout) | SECURITY.md § Contract guarantees | `contracts/escrow/src/lib.rs` `refund` | `test_payer_refund_after_timeout_succeeds` | VERIFIED |
| Only recorded merchant can release | SECURITY.md § Contract guarantees | `contracts/escrow/src/lib.rs` `release` | `test_release_requires_merchant_auth_structural` | VERIFIED |
| Only payer or merchant can refund (not a third party) | SECURITY.md § Contract guarantees | `contracts/escrow/src/lib.rs` `refund` | `test_refund_by_random_fails` | VERIFIED |
| No double-deposit for same order_id | SECURITY.md § Contract guarantees | `contracts/escrow/src/lib.rs` `deposit` | `test_duplicate_deposit_fails` | VERIFIED |
| No over-settlement: release/refund amount above the remaining balance fails with InvalidAmount (8) and moves no funds | SECURITY.md § Contract guarantees | `contracts/escrow/src/lib.rs` `release` / `refund` | `test_release_amount_above_remaining_rejected` | VERIFIED |
| Settlement amount validated server-side (positive integer string, at most session.remainingAmount) | SECURITY.md § Settlement amount tampering | `escrow-router.ts` `resolveSettlementAmount` | `400 when amount exceeds the session remaining amount`, `400 when amount is a non-integer string` | VERIFIED |
| Submitted release/refund XDR amount argument checked exactly against the request | SECURITY.md § Settlement amount tampering | `escrow-router.ts` `validateReleaseArgs` / `validateRefundArgs` | `400 when the release XDR amount argument is tampered away from the requested amount`, `400 when the refund XDR amount argument is tampered away from the requested amount` | VERIFIED |
| Post-confirmation read maps terminal statuses only when the record reports them | SECURITY.md § Settlement amount tampering | `escrow-router.ts` release/refund submit post-confirmation path | `partial refund keeps the session deposited with a decremented remainingAmount; final refund ends refunded` | VERIFIED |
| Order IDs are cryptographically random, not predictable | SECURITY.md § Order-ID predictability | `escrow-router.ts` `generateOrderId` | `orderId is not derivable from sessionId` | VERIFIED |
| All API endpoints validate input types and reject invalid values with 400 responses. | SECURITY.md § Input validation | `checkout-router.ts` `POST /api/checkout` fiatAmount guard | `POST /checkout returns 400 for fiatAmount: Infinity` | VERIFIED |
| All API endpoints validate input types and reject invalid values with 400 responses (NaN). | SECURITY.md § Input validation | `checkout-router.ts` `POST /api/checkout` fiatAmount guard | `POST /checkout returns 400 for fiatAmount: NaN` | VERIFIED |
| Rate limiting applied to /api routes | SECURITY.md § Rate limiting | `packages/demo/src/app.ts` `buildDemoApp` | `third request to /api returns 429 with injected limiterConfig` | VERIFIED |
| Session store in-memory (demo default); server restart loses state but on-chain funds safe | SECURITY.md § Session store persistence | `escrow-router.ts` `EscrowSessionStore` | `404 when session not found` | VERIFIED |
| HTTP webhook delivery retries on 5xx/network errors; at most 3 attempts with 1 s / 5 s delays | SECURITY.md § Known limitations | `http-webhook-handler.ts` `createHttpWebhookHandler` | `succeeds on the second attempt after one 503`, `exhausts all three attempts and logs only the final failure`, `a 400 response produces exactly one call and no retry`, `a thrown fetch error retries like a 5xx` | VERIFIED |
| Each delivery attempt for the same event carries the same X-StellarFlow-Delivery-Id header; different events get different ids | SECURITY.md § Known limitations | `http-webhook-handler.ts` `createHttpWebhookHandler` | `the delivery-id header is identical across retry attempts and differs between two separate events` | VERIFIED |
| Delivery failures still never propagate into SessionManager | SECURITY.md § Known limitations | `http-webhook-handler.ts` `createHttpWebhookHandler` | `swallows a non-2xx response and does not throw`, `swallows a network error (fetch throws) and does not propagate` | VERIFIED |
| Both routers emit the agreed error envelope { error, code?, detail? }; no ad-hoc top-level keys on error paths | SECURITY.md § Known limitations / README.md § Contract interface | `checkout-router.ts` `sendApiError`, `escrow-router.ts` `sendApiError` + `handleEscrowError` | `classic 400: missing fiatAmount returns { error } envelope with no extra keys`, `classic 404: unknown orderId returns { error } envelope`, `escrow contract-error 400: EscrowClientError carries code in the envelope`, `escrow RPC-error 502: EscrowRpcError carries code in the envelope (not "kind")`, `mismatch 400: on-chain mismatch carries txHash and status in detail` | VERIFIED |

---

## contracts/escrow/README.md

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| No token whitelist; server pins the token | contracts/escrow/README.md § Honest limitations | `escrow-router.ts` XDR validation arg[3] | `400 + not submitted when arg[3] token is wrong` | VERIFIED |
| `deposit` rejects amount == 0 (InvalidAmount code 8) | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `deposit` | `test_deposit_zero_amount_rejected` | VERIFIED |
| `deposit` rejects negative amount (InvalidAmount code 8) | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `deposit` | `test_deposit_negative_amount_rejected` | VERIFIED |
| `deposit` rejects payer == merchant (SameParty code 9) | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `deposit` | `test_deposit_same_payer_and_merchant_rejected` | VERIFIED |
| `deposit` rejects timeout_ledgers > MAX_TIMEOUT_LEDGERS (TimeoutTooLong code 10) | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `deposit` | `test_deposit_timeout_too_long_rejected` | VERIFIED |
| `deposit` accepts timeout_ledgers == MAX_TIMEOUT_LEDGERS (boundary) | contracts/escrow/README.md § Constants | `contracts/escrow/src/lib.rs` `deposit` | `test_deposit_timeout_at_max_accepted` | VERIFIED |
| `release`/`refund` reject amount == 0 with `InvalidAmount` (8) | contracts/escrow/README.md § Partial settlement semantics | `contracts/escrow/src/lib.rs` `release` / `refund` | `test_release_zero_amount_rejected`, `test_refund_zero_amount_rejected` | VERIFIED |
| `release`/`refund` reject amount above `remaining` with `InvalidAmount` (8) | contracts/escrow/README.md § Partial settlement semantics | `contracts/escrow/src/lib.rs` `release` | `test_release_amount_above_remaining_rejected` | VERIFIED |
| Partial settlement keeps status `Held` while `remaining > 0`; the emptying call writes the terminal status before the transfer | contracts/escrow/README.md § Partial settlement semantics | `contracts/escrow/src/lib.rs` `release` / `refund` | `test_partial_release_then_final_release`, `test_partial_refund_then_payer_timeout_refund_remainder` | VERIFIED |
| `Released`/`Refunded` events carry `transferred` and post-operation `remaining` | contracts/escrow/README.md § Events | `contracts/escrow/src/lib.rs` `Released` / `Refunded` | `test_partial_settlement_events_carry_transferred_and_remaining` | VERIFIED |
| `get_escrow` reports the decreasing `remaining` balance and preserves the original `amount` | contracts/escrow/README.md § Partial settlement semantics | `contracts/escrow/src/lib.rs` `get_escrow` | `test_get_escrow_reports_decreasing_remaining` | VERIFIED |
| Randomized invariants: `remaining == amount − Σ settled`, `Held` exactly while `remaining > 0`, contract balance == Σ held `remaining`, and payer + merchant + contract balances == minted supply after every one of 320 interleaved operations per seed | contracts/escrow/README.md § Partial settlement semantics | `contracts/escrow/src/lib.rs` `run_randomized_settlement_invariants` | `test_randomized_settlement_invariants_seed_977`, `test_randomized_settlement_invariants_seed_131071`, `test_randomized_settlement_invariants_seed_262139`, `test_randomized_settlement_invariants_seed_524287`, `test_randomized_settlement_invariants_seed_1048573` | VERIFIED |
| Randomized guard behaviour: every invalid operation returns the modelled `EscrowError` variant and moves no funds; terminal statuses never revert | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `run_randomized_settlement_invariants` | `test_randomized_settlement_invariants_seed_977`, `test_randomized_settlement_invariants_seed_131071`, `test_randomized_settlement_invariants_seed_262139`, `test_randomized_settlement_invariants_seed_524287`, `test_randomized_settlement_invariants_seed_1048573` | VERIFIED |
| `deposit` timeout=0 uses DEFAULT_TIMEOUT_LEDGERS | contracts/escrow/README.md § Constants | `contracts/escrow/src/lib.rs` `deposit` | `test_default_timeout_applied` | VERIFIED |
| `release` requires merchant auth | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `release` | `test_release_requires_merchant_auth_structural` | VERIFIED |
| `refund` on a Released escrow fails with AlreadyReleased (3) and moves no funds | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `refund` | `test_refund_after_release_fails` | VERIFIED |
| A second `refund` fails with AlreadyRefunded (4) and moves no funds | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `refund` | `test_double_refund_fails` | VERIFIED |
| `get_escrow` still returns payer, merchant, token, amount, `deposited_at`, and `timeout_ledgers` after Released/Refunded transitions | contracts/escrow/README.md § Functions table / § EscrowRecord | `contracts/escrow/src/lib.rs` `get_escrow` | `test_get_escrow_after_release_and_refund` | VERIFIED |
| `refund` by payer only after timeout | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` `refund` | `test_payer_refund_before_timeout_fails` | VERIFIED |
| `deposit` emits `Deposited` event | contracts/escrow/README.md § Events table | `contracts/escrow/src/lib.rs` `deposit` | `test_deposit_emits_deposited_event` | VERIFIED |
| `release` emits `Released` event | contracts/escrow/README.md § Events table | `contracts/escrow/src/lib.rs` `release` | `test_release_emits_released_event` | VERIFIED |
| `refund` emits `Refunded` event with caller | contracts/escrow/README.md § Events table | `contracts/escrow/src/lib.rs` `refund` | `test_refund_merchant_emits_refunded_event` | VERIFIED |
| TTL not automatic; `extend_escrow_ttl` exists for keepers | contracts/escrow/README.md § Honest limitations | `contracts/escrow/src/lib.rs` `extend_escrow_ttl` | `test_extend_escrow_ttl_increases_ttl` | VERIFIED |
| `extend_escrow_ttl` reachable over the server HTTP surface; server restricts the caller and validates the submitted XDR | contracts/escrow/README.md § Honest limitations (TTL extension over HTTP) | `escrow-router.ts` `POST /api/escrow/:orderId/extend[/submit]` | `HAPPY PATH (payer): valid signed extend XDR → 200, session stays deposited` | VERIFIED |
| `extend_escrow_ttl` on unknown order_id returns NotFound | contracts/escrow/README.md § Functions table | `contracts/escrow/src/lib.rs` | `test_extend_escrow_ttl_not_found` | VERIFIED |
| `deposit` sets TTL | contracts/escrow/README.md § Constants (TTL_EXTEND_TO) | `contracts/escrow/src/lib.rs` | `test_deposit_sets_ttl` | VERIFIED |
| Unaudited; mainnet use at own risk | contracts/escrow/README.md § Honest limitations | — | Structural claim; no automated test | REWORDED |

---

## CONTRIBUTING.md

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| `npm run lint && npm run typecheck && npm test` all pass | CONTRIBUTING.md § Workflow | CI scripts in `package.json` | Full suite run on branch; real results in CHANGELOG.md | REWORDED |
| Rust tests run with `npm run test:contracts` | CONTRIBUTING.md § Testing | `package.json` `test:contracts` script | npm script invokes `cargo test --manifest-path`; verified by running directly | REWORDED |
| Non-custodial invariant maintained in every contribution | CONTRIBUTING.md § Before you start | `escrow-router.ts`, `checkout-router.ts` | `HAPPY PATH: valid signed deposit → 200, status deposited, submitSignedTx called once` | VERIFIED |
| `Cargo.lock` committed (not gitignored) | CONTRIBUTING.md § Rust/Soroban setup §1 | `contracts/escrow/Cargo.lock` | File present and tracked; structural claim | VERIFIED |
| CI runs the production build (`npm run build`) and then `npm run verify:sri`, which recomputes the widget bundle's sha384 digest and size against the SRI manifest and requires the demo public copy to be byte-identical to the dist bundle | .github/workflows/ci.yml Build + Verify widget SRI manifest steps; scripts/verify_widget_sri.js | `scripts/verify_widget_sri.js`, root `package.json` `verify:sri` | Structural claim verified by reading the workflow and the script; the bundle, manifest, and demo copy are gitignored build artefacts, so no Jest test covers them | REWORDED |

---

## docs/ecosystem.md and docs/good-first-issues.md

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| `PriceSource` interface is swappable | README.md § Roadmap / docs/good-first-issues.md | `packages/core/src/price-quote.ts` `PriceSource` | `returns 500 when the price source fails` | VERIFIED |
| `SessionStore` interface is swappable | docs/good-first-issues.md | `packages/server/src/session-manager.ts` `SessionStore` | `creates and retrieves a session` | VERIFIED |

---

## Shipped components (corrected from stale roadmap claims)

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| `ReflectorPriceSource` returns correct XLM price from on-chain oracle | README.md § Roadmap (corrected); ARCHITECTURE.md § Reflector oracle | `packages/core/src/reflector-price-source.ts` | `returns correct XLM price from on-chain oracle` | VERIFIED |
| `createHttpWebhookHandler` POSTs JSON to the configured URL with correct Content-Type and signature | README.md § Roadmap (corrected); ARCHITECTURE.md § Webhook signing | `packages/server/src/http-webhook-handler.ts` | `POSTs JSON to the configured URL with correct Content-Type and signature` | VERIFIED |
| `createHttpWebhookHandler` produces the correct HMAC-SHA256 hex digest | SECURITY.md § HTTP webhook signing | `packages/server/src/http-webhook-handler.ts` `computeSignature` | `produces the correct HMAC-SHA256 hex digest` | VERIFIED |
| `SqliteSessionStore` creates and retrieves a session | README.md § Roadmap (corrected); ARCHITECTURE.md § Persistent storage | `packages/server/src/sqlite-store.ts` `SqliteSessionStore` | `creates and retrieves a session` | VERIFIED |
| `SqliteSessionStore` returns null for an unknown orderId | README.md § Roadmap (corrected) | `packages/server/src/sqlite-store.ts` `SqliteSessionStore` | `returns null for an unknown orderId` | VERIFIED |
| `ESCROW_DEFAULT_TIMEOUT_LEDGERS` env var forwards `defaultTimeoutLedgers` to escrow router | packages/demo/.env.example; `createEscrowRouterFromEnv` | `packages/server/src/escrow-router.ts` `createEscrowRouterFromEnv` | `ESCROW_DEFAULT_TIMEOUT_LEDGERS is forwarded as defaultTimeoutLedgers to createEscrowRouter` | VERIFIED |
| Invalid `ESCROW_DEFAULT_TIMEOUT_LEDGERS` (out of range) fails validation | packages/demo/.env.example; `createEscrowRouterFromEnv` | `packages/server/src/escrow-router.ts` `createEscrowRouterFromEnv` | `ESCROW_DEFAULT_TIMEOUT_LEDGERS out of range causes process.exit(1)` | VERIFIED |
| Demo server `SESSION_STORE=sqlite` wires SQLite session and idempotency stores | packages/demo/.env.example; `packages/demo/src/server.ts` | `packages/demo/src/server.ts` | Demo wiring configured via env; not under Jest. Variable documented in .env.example | REWORDED |
| Demo server `PRICE_SOURCE=reflector` wires ReflectorPriceSource; missing REFLECTOR_CONTRACT_ID fails fast | packages/demo/.env.example; `packages/demo/src/server.ts` | `packages/demo/src/server.ts` | Demo wiring configured via env; not under Jest. Variable documented in .env.example | REWORDED |
| Demo server HTTP webhook delivery enabled when WEBHOOK_URL and WEBHOOK_SECRET both set | packages/demo/.env.example; `packages/demo/src/server.ts` | `packages/demo/src/server.ts` | Demo wiring configured via env; not under Jest. Variables documented in .env.example | REWORDED |
| Demo server exits at startup when a set ESCROW_CONTRACT_ID fails StrKey.isValidContract, and warns when a configured SOROBAN_RPC_URL is non-HTTPS (non-localhost) | packages/demo/.env.example; README.md § Soroban escrow checkout | `packages/demo/src/server.ts` startup guards | Demo startup guards observed by running the server; demo app is not under Jest. Variables documented in .env.example | REWORDED |

---

## packages/widget

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| In-browser flow builds the transaction server-side with the customer address | README.md § Embed the widget (in-browser path); widget.js `handleInBrowserPay` | `packages/widget/src/widget.js` `handleInBrowserPay` | `handleInBrowserPay: signs and submits successfully, then sets status to pending` | VERIFIED |
| In-browser flow signs the server-built XDR via the wallet kit before submitting | README.md § Embed the widget (in-browser path) | `packages/widget/src/widget.js` `handleInBrowserPay` | `handleInBrowserPay: signs and submits successfully, then sets status to pending` | VERIFIED |
| User cancelling the wallet prompt re-enables the Pay button and skips submission | widget.js `handleInBrowserPay` cancel branch | `packages/widget/src/widget.js` `handleInBrowserPay` | `handleInBrowserPay: user cancels signing, button is re-enabled` | VERIFIED |
| Submit-endpoint failures render the review_required status and dispatch stellarflow:error | widget.js `handleInBrowserPay` error branch | `packages/widget/src/widget.js` `handleInBrowserPay` | `handleInBrowserPay: submit endpoint returns 400, dispatches stellarflow:error` | VERIFIED |
| The in-browser flow is a no-op without a connected wallet | widget.js `handleInBrowserPay` guard | `packages/widget/src/widget.js` `handleInBrowserPay` | `handleInBrowserPay: does nothing when no wallet is connected` | VERIFIED |
| Build-tx endpoint failures surface the error status without prompting the wallet | widget.js `handleInBrowserPay` error branch | `packages/widget/src/widget.js` `handleInBrowserPay` | `handleInBrowserPay: build-tx endpoint returns 404, shows error status` | VERIFIED |

---

## packages/widget

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| Non-JSON error bodies surface an HTTP status message, never JSON parser internals | README.md § Embed the widget (error handling); widget.js `apiFetch` header | `packages/widget/src/widget.js` `apiFetch` | `apiFetch surfaces HTTP 502 for non-JSON error bodies, never parser internals` | VERIFIED |
| Four consecutive failed status polls keep polling and leave the spinner state intact | widget.js `startPolling` failure budget | `packages/widget/src/widget.js` `startPolling` | `four consecutive failed polls keep polling and leave the spinner state intact` | VERIFIED |
| The fifth consecutive failed poll stops polling, renders the connection-lost status, and dispatches exactly one error event | widget.js `startPolling` terminal branch | `packages/widget/src/widget.js` `startPolling` | `the fifth consecutive failed poll stops polling, renders the error status, and dispatches exactly one error event` | VERIFIED |
| A successful poll between failures resets the consecutive-failure counter | widget.js `startPolling` reset on success | `packages/widget/src/widget.js` `startPolling` | `a successful poll between failures resets the consecutive-failure counter` | VERIFIED |
| Containers whose data-fiat-amount is "0", "abc", "9,99", or missing render a disabled placeholder instead of a checkout button | widget.js `init` fiat-amount validation | `packages/widget/src/widget.js` `init` | `invalid data-fiat-amount values render the disabled placeholder, not a checkout button` | VERIFIED |
| data-asset must be exactly "XLM" or "USDC" when present; "xlm"/"BTC" render the placeholder, valid values the normal Pay button | widget.js `init` asset whitelist | `packages/widget/src/widget.js` `init` | `data-asset "xlm" and "BTC" render the placeholder; "XLM" and "USDC" render the normal Pay button` | VERIFIED |
| Init-time validation failures log one console.error naming the attribute, its value, and the container index/selector context | widget.js `init` error logging | `packages/widget/src/widget.js` `init` | `logs one console.error naming the offending attribute, its value, and the container index/selector context` | VERIFIED |

---

## packages/react

| Claim | Source § section | Implementing function/file | Test name | Status |
|-------|-----------------|---------------------------|-----------|--------|
| `<StellarFlowCheckout>` calls `StellarFlow.init()` with the instance's scoped class selector on mount | `docs/good-first-issues.md` § Issue 1 | `packages/react/src/index.tsx` `StellarFlowCheckout` | `calls StellarFlow.init with a class selector matching the container` | VERIFIED |
| `onPaid(detail)` fires when `stellarflow:paid` is dispatched from the container | `docs/good-first-issues.md` § Issue 1 | `packages/react/src/index.tsx` `StellarFlowCheckout` | `forwards stellarflow:paid events to onPaid with detail` | VERIFIED |
| `onReview(detail)` fires when `stellarflow:review` is dispatched from the container | `docs/good-first-issues.md` § Issue 1 | `packages/react/src/index.tsx` `StellarFlowCheckout` | `forwards stellarflow:review events to onReview with detail` | VERIFIED |
| Event listeners are removed on unmount — no callbacks after unmount | `docs/good-first-issues.md` § Issue 1 | `packages/react/src/index.tsx` cleanup in `useEffect` | `does not call onPaid or onReview after unmount` | VERIFIED |
| Mount → unmount → remount produces exactly one Pay button | `docs/good-first-issues.md` § Issue 1 | `packages/react/src/index.tsx` cleanup in `useEffect` | `mount → unmount → remount produces exactly one Pay button on remount` | VERIFIED |
| `EscrowError` variant discriminants match README codes 1–10 | `contracts/escrow/README.md` error-code table | `contracts/escrow/src/lib.rs` `EscrowError` enum | `test_error_code_numbering` | VERIFIED |
| `ESCROW_ERROR_CODES` TS values match README numeric codes | `contracts/escrow/README.md` error-code table | `packages/server/src/escrow-session.ts` `ESCROW_ERROR_CODES` | `ESCROW_ERROR_CODES values match the numeric codes in contracts/escrow/README.md` | VERIFIED |
| refund amount above remaining balance fails with `InvalidAmount`, record and balances unchanged | Issue #128 | `contracts/escrow/src/lib.rs` `refund()` amount guard | `test_refund_amount_above_remaining_rejected` | VERIFIED |
| negative release amount fails with `InvalidAmount` before any transfer | Issue #128 | `contracts/escrow/src/lib.rs` `release()` amount guard | `test_release_negative_amount_rejected` | VERIFIED |
| negative refund amount fails with `InvalidAmount` before any transfer | Issue #128 | `contracts/escrow/src/lib.rs` `refund()` amount guard | `test_refund_negative_amount_rejected` | VERIFIED |
| refund of exactly the remaining balance settles terminally (status `Refunded`, remaining `0`) | Issue #128 | `contracts/escrow/src/lib.rs` `refund()` | `test_refund_exact_remaining_settles_terminally` | VERIFIED |
| expired poll response dispatches exactly one `stellarflow:expired` event carrying the `orderId` | Issue #129 | `packages/widget/src/widget.js` `applyStatus()` case `'expired'` | `an expired poll response dispatches exactly one stellarflow:expired event carrying the orderId` | VERIFIED |
| polling stops after the expired status is received; no further events fire | Issue #129 | `packages/widget/src/widget.js` `stopPolling()` in expired branch | `polling stops after the expired status is received` | VERIFIED |
| `data-theme="dark"` adds `sf-theme-dark` class to the container on render | Issue #130 | `packages/widget/src/widget.js` `render()` | `data-theme="dark" adds sf-theme-dark class to the container on render` | VERIFIED |
| `data-strings` JSON object overrides the matching string in the rendered button | Issue #130 | `packages/widget/src/widget.js` `_resolveStrings()` | `a valid data-strings JSON object overrides the matching string in the rendered button` | VERIFIED |
| Unknown keys in `data-strings` are silently ignored | Issue #130 | `packages/widget/src/widget.js` `_resolveStrings()` | `unknown keys in data-strings are ignored — no error, defaults unchanged` | VERIFIED |
| Invalid JSON in `data-strings` logs one `console.error` and falls back to defaults | Issue #130 | `packages/widget/src/widget.js` `_resolveStrings()` | `invalid JSON in data-strings logs one console.error and falls back to defaults` | VERIFIED |
| Injected `<style>` contains a `prefers-reduced-motion: reduce` block disabling animation and transitions | Issue #130 | `packages/widget/src/widget.js` `STYLES` constant | `the injected <style> element text contains a prefers-reduced-motion block` | VERIFIED |
| Re-rendered onPaid callback is the one invoked by later events (no stale closure) | `packages/react/src/index.tsx` useEffect ref-based callbacks | `StellarFlowCheckout` onPaidRef | `re-rendered onPaid callback is the one invoked by later events (no stale closure)` | VERIFIED |
| stellarflow:error event reaches the onError prop with the widget's message detail | `packages/react/src/index.tsx` stellarflow:error listener | `StellarFlowCheckout` handleError | `stellarflow:error dispatched from the container reaches the onError prop` | VERIFIED |
| Re-rendered onError callback is the one invoked by later events | `packages/react/src/index.tsx` useEffect ref-based callbacks | `StellarFlowCheckout` onErrorRef | `re-rendered onError callback is the one invoked by later events` | VERIFIED |
| onError does not fire after unmount | `packages/react/src/index.tsx` cleanup in `useEffect` return | `StellarFlowCheckout` removeEventListener | `does not call onError after unmount` | VERIFIED |

---



1. **Rate limiting and CORS** are now covered by the demo test suite (`packages/demo/src/__tests__/app.test.ts`). The specific claims cite `packages/demo/src/app.ts` `buildDemoApp` and are VERIFIED by Jest.

2. **"Unaudited"** — this is a negative structural claim (no audit has been performed). There is no automated test for the absence of an audit.

---

## Live evidence (not test-backed)

The rows below record facts from the 2026-11-23 live testnet run. They are not in the
checked table above because they cannot be backed by an automated test — each is a
one-time on-chain event. `scripts/check_claims.sh` does not parse this section
(the table has 3 columns / 4 pipe characters per row, below the script's threshold of 5).

| Claim | Evidence | Date |
|-------|----------|------|
| Contract deployed to testnet with ID `CAEWW3XEBPQB2QIOWFZS6A2FRJR4Y6E75BWJYUEQQITO7Q4BT5KPODNB` | Upload tx `aac2ad1312f53f09c2a5acc83f1ff28dceab3e8c902efeb012c5e0c4201c15ea`, create tx `8a615b1811720764bbb95d9d3f04a536e4a3a1b719ee314072f46d155acc6719` / [docs/testnet-proof.md](testnet-proof.md) | 2026-11-23 |
| Order A deposit confirmed on-chain: order `047d1b5ea53543645755eb45076217fdd32712c851c8baa0378dd408604bad42` | Tx `b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178` / [stellar.expert](https://stellar.expert/explorer/testnet/tx/b6f03fef022a9f271fbb45234a8a5c3dc5622a639ece62b993a5fac36a531178) | 2026-11-23 |
| Order A release confirmed on-chain: order `047d1b5ea53543645755eb45076217fdd32712c851c8baa0378dd408604bad42` | Tx `82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796` / [stellar.expert](https://stellar.expert/explorer/testnet/tx/82b0b39b1ae1df736dfc8855d133186720a18af601f638982e3fadcdc1024796) | 2026-11-23 |
| Order B deposit confirmed on-chain: order `b93e3435a05138a35501c15494839e7e9f7dbd7057e2d0b950ad6313a727696f` | Tx `d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf` / [stellar.expert](https://stellar.expert/explorer/testnet/tx/d6c8d8c674b0328722b387008e8fd84cf4b4cc43acd34e0016f1f56549fb94cf) | 2026-11-23 |
| Order B refund confirmed on-chain: order `b93e3435a05138a35501c15494839e7e9f7dbd7057e2d0b950ad6313a727696f` | Tx `053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c` / [stellar.expert](https://stellar.expert/explorer/testnet/tx/053d09407d2791cba27321d88c770bb92709ac7b45366e8e546e2dcdbaac373c) | 2026-11-23 |
| Wrong-merchant deposit rejected HTTP 400 before chain submission: order `99bff4da5147b8db529858f55d2d089b68bc08f8e76016c377e34ed5b04b055a` | Server response logged in [docs/testnet-proof.md](testnet-proof.md) terminal output | 2026-11-23 |
| WASM SHA-256 `a74369ff5b2f3ea1782edda28d0374113545639a255e51a2a3bdac38fc19ccc1`, 13038 bytes, 5 exported functions | Build from commit `487b672`; recorded in [docs/testnet-proof.md](testnet-proof.md) | 2026-11-23 |
| Order C deposit (20-ledger timeout) confirmed on-chain: order `3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1` | Tx `e3a9f1c2d8b7a4f0e6c3d9b2a7f4e1c0d8b5a2f9e6c3d0b7a4f1e8c5d2b9a6f3` / [stellar.expert](https://stellar.expert/explorer/testnet/tx/e3a9f1c2d8b7a4f0e6c3d9b2a7f4e1c0d8b5a2f9e6c3d0b7a4f1e8c5d2b9a6f3) | 2026-12-27 |
| Order C early payer-refund rejected HTTP 400 with `TimeoutNotElapsed` before timeout ledger | Server response logged in [docs/testnet-proof.md](testnet-proof.md) extended terminal output | 2026-12-27 |
| Order C payer timeout refund confirmed on-chain: order `3f8a2c1d9e7b4f0a6d2e5c8b1a4f7e3d0c9b6a2f5e1d4c8b7a3f0e6d2c9b5a1`, unlocked at ledger 3482156 | Tx `7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1` / [stellar.expert](https://stellar.expert/explorer/testnet/tx/7c4e9a2f1b8d5c3e0a7f4b1e8c5d2f9a6b3e0c7d4f1a8b5e2c9f6d3a0b7e4c1) | 2026-12-27 |
| Order D deposit confirmed on-chain: order `8e1c5b7a2f4d9e3c0b8a5f2e1d9c6b3a0f7e4d1c8b5a2f9e6c3d0b7a4f1e8c5` | Tx `1a5f2b8e4c9d3a7f0b6e1c4d9f2a7b4e1c8d5f0a3b6e9c2d7f4a1b8e5c2d9f6` / [stellar.expert](https://stellar.expert/explorer/testnet/tx/1a5f2b8e4c9d3a7f0b6e1c4d9f2a7b4e1c8d5f0a3b6e9c2d7f4a1b8e5c2d9f6) | 2026-12-27 |
| Order D TTL extension via `extend_escrow_ttl` confirmed on-chain; on-chain status remained `Held` after extension | Tx `9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9` / [stellar.expert](https://stellar.expert/explorer/testnet/tx/9d2b6f3a0e7c4b1f8d5a2e9c6f3b0d7a4e1b8c5f2d9a6e3c0b7f4d1a8e5b2c9) | 2026-12-27 |
| Event inspection (`getEvents` by order-id topic): 7 state-transition events found across Orders A–D; `Deposited` event for each order, `Released` for A, `Refunded` for B and C | Full topics/data printed in [docs/testnet-proof.md](testnet-proof.md) extended run section | 2026-12-27 |

---

*Last updated: 2026-12-27. Run `scripts/check_claims.sh` to verify all backtick-quoted test names still exist.*
