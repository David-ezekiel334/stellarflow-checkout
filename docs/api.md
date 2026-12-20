# StellarFlow Checkout — API Reference

This document is the authoritative reference for all HTTP endpoints exposed by
the StellarFlow Checkout server. It covers both the classic Horizon-based
checkout router and the Soroban escrow router. For tutorial walkthroughs
(curl examples, widget integration, server-side webhook handling) see the
project [README](../README.md).

A drift-guard test at
[`packages/server/src/__tests__/api-docs.test.ts`](../packages/server/src/__tests__/api-docs.test.ts)
verifies that every route documented here matches a registered Express route and
fails the test suite when either side drifts.

---

## Base path and content type

All routes are mounted at `/api`. Every response has `Content-Type: application/json`.

---

## Classic checkout routes

The classic checkout router (`checkout-router.ts`) handles Horizon-based
payments.  Sessions are identified by a small sequential integer `orderId`
that doubles as the payment `MEMO_ID`.

### Session statuses (classic)

| Status | Meaning |
|--------|---------|
| `pending` | Session created, no confirmed payment yet |
| `submitting` | Signed XDR has been submitted to Horizon, awaiting confirmation |
| `paid` | Exact payment confirmed on-chain |
| `overpaid` | Payment confirmed; amount exceeded the quoted amount beyond tolerance |
| `expired` | Quote window closed before a confirmed payment |
| `underpayment` | Payment received but amount was less than quoted |
| `wrong_asset` | Payment received in the wrong asset |
| `review_required` | Payment needs manual review for any other reason |

---

### POST /api/checkout

Create a checkout session. Returns a SEP-0007 URI, QR codes, and a one-time
session token.

**Authentication:** none

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `fiatAmount` | `number` | ✅ | Positive finite number; the fiat amount the customer owes |
| `assetCode` | `string` | ✅ | `"XLM"` or `"USDC"` |
| `label` | `string` | ❌ | Human-readable order label; defaults to `"Order #<orderId>"` |

**Response `201 Created`:**

| Field | Type | Description |
|-------|------|-------------|
| `orderId` | `string` | Sequential integer order ID (also used as `MEMO_ID`) |
| `status` | `string` | Always `"pending"` |
| `sessionToken` | `string` | 32 random bytes as a 64-character hex string; used as `X-StellarFlow-Session-Token` on `GET /api/checkout/:orderId` to unlock the full payload |
| `quote.cryptoAmount` | `string` | Amount in the chosen asset (7 decimal places) |
| `quote.assetCode` | `string` | `"XLM"` or `"USDC"` |
| `quote.pricePerUnit` | `number` | Exchange rate at quote time |
| `quote.fiatAmount` | `number` | Fiat amount from the request |
| `quote.expiresAt` | `string` | ISO 8601 timestamp when the quote expires |
| `quote.source` | `string` | Price source identifier |
| `payment.destination` | `string` | Merchant's Stellar address |
| `payment.sep0007Uri` | `string` | SEP-0007 `web+stellar:pay?...` URI |
| `payment.qrDataUrl` | `string` | PNG QR code as a `data:image/png;base64,...` URL |
| `payment.qrSvg` | `string` | SVG QR code string |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `fiatAmount` is not a positive finite number |
| `400` | `assetCode` is not `"XLM"` or `"USDC"` |
| `500` | Internal server error (e.g. price source unavailable) |

---

### GET /api/checkout/:orderId

Poll session status. The response payload depends on whether the caller presents
the matching session token.

**Authentication:** optional — `X-StellarFlow-Session-Token: <sessionToken>` header

**Path parameter:** `orderId` — the integer order ID returned by `POST /api/checkout`

**Response `200 OK` (without token or with wrong token):**

| Field | Type | Description |
|-------|------|-------------|
| `orderId` | `string` | Order ID |
| `status` | `string` | Current session status (see status table above) |
| `expiresAt` | `string` | ISO 8601 expiry timestamp |

**Response `200 OK` (with matching `X-StellarFlow-Session-Token`):**

| Field | Type | Description |
|-------|------|-------------|
| `orderId` | `string` | Order ID |
| `status` | `string` | Current session status |
| `label` | `string` | Order label |
| `expiresAt` | `string` | ISO 8601 expiry timestamp |
| `asset` | `object` | `{ code: string, issuer?: string }` |
| `amount` | `string` | Quoted crypto amount |

**Side effect:** if the session is `submitting` and the quote has expired,
the status transitions to `expired` as part of this GET.

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `orderId` is not a valid integer |
| `404` | Session not found |
| `500` | Internal server error |

---

### POST /api/checkout/:orderId/tx

Build an unsigned Stellar payment transaction for in-browser wallet signing.
The server never receives or stores a private key.

**Authentication:** none

**Path parameter:** `orderId`

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `customerAddress` | `string` | ✅ | Valid Stellar public key (`G...`) of the paying customer |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `txXdr` | `string` | Base64-encoded unsigned transaction XDR |
| `networkPassphrase` | `string` | Stellar network passphrase for the configured network |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `customerAddress` is not a valid Stellar public key |
| `400` | Customer Stellar account not found or not funded on Horizon |
| `400` | `orderId` is not a valid integer |
| `404` | Session not found |
| `409` | Session is not in `pending` state |
| `410` | Session quote has expired |
| `500` | Internal server error |

---

### POST /api/checkout/:orderId/submit

Validate and submit a signed transaction XDR to Horizon. Before forwarding,
the server validates that the parsed transaction's operations exactly match the
checkout session (destination, asset, amount, `MEMO_ID`). Rejection here discards
the XDR without submitting anything.

**Authentication:** none

**Path parameter:** `orderId`

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedTxXdr` | `string` | ✅ | Wallet-signed transaction XDR (base64) |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `hash` | `string` | Transaction hash on Horizon |
| `ledger` | `number \| null` | Ledger number; `null` when not returned by Horizon |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `signedTxXdr` is missing or empty |
| `400` | XDR cannot be parsed as a valid transaction |
| `400` | FeeBump transaction submitted (not accepted) |
| `400` | Memo type or value does not match `MEMO_ID` = `orderId` |
| `400` | Transaction does not have exactly one operation |
| `400` | Operation is not a payment |
| `400` | Destination, asset, or amount does not match the session |
| `400` | Horizon rejected the transaction (see error codes below) |
| `400` | `orderId` is not a valid integer |
| `404` | Session not found |
| `409` | Session is not in `pending` state |
| `410` | Session quote has expired |
| `500` | Internal server error |

When Horizon rejects the transaction the response body includes a `code` field
with one of the following stable values, and a `detail.resultCodes` object
carrying the raw Horizon `transaction` and `operations` result codes for
diagnostics:

| `code` | Horizon `result_codes` |
|--------|-----------------------|
| `INSUFFICIENT_BALANCE` | `tx_insufficient_balance` or `op_underfunded` |
| `BAD_SEQUENCE` | `tx_bad_seq` |
| `NO_TRUSTLINE` | `op_no_trust` |
| `TX_EXPIRED` | `tx_too_late` |
| `DESTINATION_MISSING` | `op_no_destination` |
| `SUBMISSION_FAILED` | any other Horizon result code |

---

### GET /api/sessions

List sessions. Used by the merchant dashboard and demo UI. Supports filtering
by status and cursor-based pagination.

**Authentication:** `Authorization: Bearer <SESSIONS_API_KEY>` when
`SESSIONS_API_KEY` is configured; open otherwise.

**Query parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `status` | `string` | (all) | Comma-separated list of statuses to include (e.g. `pending,submitting`). When omitted all statuses are returned. Invalid values return `400`. |
| `limit` | `integer` | `100` | Maximum number of sessions to return. Must be between `1` and `500`. |
| `cursor` | `string` | (first page) | Exclusive lower bound on `orderId`. Pass the `nextCursor` from a previous response to retrieve the next page. |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `sessions` | `array` | Array of session summary objects |
| `sessions[].orderId` | `string` | Order ID |
| `sessions[].label` | `string` | Order label |
| `sessions[].status` | `string` | Current session status |
| `sessions[].asset` | `object` | Asset (`{ code, issuer? }`) |
| `sessions[].amount` | `string` | Quoted crypto amount |
| `sessions[].expiresAt` | `string` | ISO 8601 expiry timestamp |
| `sessions[].network` | `string` | `"testnet"` or `"mainnet"` |
| `nextCursor` | `string \| null` | The `orderId` of the last item on this page; pass as `cursor` to fetch the next page. `null` when this is the last page. |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | An unrecognised `status` value was supplied |
| `400` | `limit` is not an integer in `[1, 500]` |
| `400` | `cursor` is not a valid integer order ID |
| `401` | `SESSIONS_API_KEY` is set and the `Authorization` header is missing or wrong |
| `500` | Internal server error |

---

### GET /api/network

Return the network configuration the widget needs to initialise the Stellar
Wallets Kit without hardcoded values.

**Authentication:** none

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `network` | `string` | `"testnet"` or `"mainnet"` |
| `networkPassphrase` | `string` | Stellar network passphrase |
| `horizonUrl` | `string` | Horizon server URL for the configured network |

---

## Escrow routes

The escrow router (`escrow-router.ts`) handles Soroban-based escrow payments.
All routes require `ESCROW_CONTRACT_ID` and `SOROBAN_RPC_URL` to be set;
every endpoint returns `503 Service Unavailable` if either is absent.

Sessions are identified by a hex-encoded `orderId` (32 random bytes = 64 hex
characters) chosen at session creation.

### Session statuses (escrow)

| Status | Meaning |
|--------|---------|
| `pending` | Session created; deposit not yet confirmed on-chain |
| `deposited` | Funds confirmed held in the escrow contract |
| `fulfilled` | Merchant called release; funds transferred to merchant |
| `refunded` | Funds returned to payer |
| `failed` | Deposit transaction failed or timed out without confirmation |
| `mismatch` | Deposit confirmed but on-chain payer/merchant/amount/token does not match the session — terminal error requiring manual investigation |

### Contract error codes

| Code | Name | HTTP status | Meaning |
|------|------|-------------|---------|
| 1 | `AlreadyExists` | 409 | An escrow record for this `order_id` already exists |
| 2 | `NotFound` | 404 | No escrow record found for this `order_id` |
| 3 | `NotHeld` | 409 | Operation requires escrow status `Held` |
| 4 | `NotAuthorized` | 409 | Caller is not the recorded merchant or payer |
| 5 | `TimeoutNotReached` | 403 | Payer self-refund attempted before timeout ledger |
| 6 | `Unauthorized` | 403 | Generic auth failure from the contract |
| 7 | `AlreadySettled` | 409 | Escrow is already in a terminal state |
| 8 | `InvalidAmount` | 400 | Amount is zero or exceeds remaining balance |
| 9 | `SameParty` | 400 | Payer and merchant are the same address |
| 10 | `TimeoutTooLong` | 400 | `timeoutLedgers` exceeds the contract maximum |

### RPC error kinds

| Kind | HTTP status | Meaning |
|------|-------------|---------|
| `SIMULATION_FAILED` | 400 | Soroban simulation rejected the transaction |
| `SEND_FAILED` | 502 | Soroban RPC rejected the submitted transaction |
| `TX_FAILED` | 400 | Transaction confirmed but with a failed status on-chain |
| `POLL_TIMEOUT` | 504 | Transaction hash not confirmed within the poll deadline (30 s) |
| `INVALID_XDR` | 400 | XDR could not be parsed |
| `NETWORK_ERROR` | 502 | Network-level failure reaching the Soroban RPC |

---

### POST /api/escrow

Create an escrow session and receive an unsigned deposit transaction XDR.

**Authentication:** none

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `payerAddress` | `string` | ✅ | Stellar public key of the payer (`G...`) |
| `merchantAddress` | `string` | ✅ | Stellar public key of the merchant (`G...`); must differ from `payerAddress` |
| `tokenContractId` | `string` | ✅ | Stellar contract address of the SAC token (`C...`) |
| `amount` | `string` | ✅ | Positive integer string in token smallest units (e.g. `"10000000"` for 1 XLM) |
| `timeoutLedgers` | `number` | ❌ | Ledgers until payer self-refund is allowed (`1`–`6307200`); omit to use the server default |


Server-side allow-lists (optional): when `ESCROW_ALLOWED_MERCHANTS` / `ESCROW_ALLOWED_TOKENS` are configured (or the equivalent `createEscrowRouter` options are set), only listed values are accepted; others are rejected with `403` (`MERCHANT_NOT_ALLOWED` / `TOKEN_NOT_ALLOWED`) before a session is created and before any XDR is built. When unset, any valid merchant/token is accepted (backward compatible).

**Response `201 Created`:**

| Field | Type | Description |
|-------|------|-------------|
| `orderId` | `string` | 64-character hex string (32 random bytes); on-chain escrow key |
| `sessionId` | `string` | Server-assigned sequential session ID |
| `status` | `string` | Always `"pending"` |
| `unsignedDepositXdr` | `string` | Base64-encoded unsigned deposit transaction XDR |
| `networkPassphrase` | `string` | Stellar network passphrase |
| `createdAt` | `string` | ISO 8601 creation timestamp |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `payerAddress` or `merchantAddress` is not a valid Stellar public key |
| `400` | `payerAddress` equals `merchantAddress` (self-escrow) |
| `400` | `tokenContractId` is not a valid Stellar contract address |
| `400` | `amount` is not a positive integer string |
| `400` | `timeoutLedgers` is present but not an integer in `[1, 6307200]` |
| `400` | Contract simulation failed (see contract error codes) |
| `503` | Escrow not configured |

---

### POST /api/escrow/:orderId/submit

Submit the wallet-signed deposit XDR. Validates all 13 XDR arguments against the
session before forwarding to the Soroban RPC, then verifies the on-chain record
after confirmation.

**Authentication:** none

**Path parameter:** `orderId` — the 64-character hex order ID

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedDepositXdr` | `string` | ✅ | Wallet-signed deposit transaction XDR (base64) |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `txHash` | `string` | On-chain transaction hash |
| `status` | `string` | `"deposited"` |
| `orderId` | `string` | Order ID |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `signedDepositXdr` is missing or empty |
| `400` | XDR fails structural or argument validation (wrong operation type, source, contract, method, payer, merchant, amount, token, order\_id, or timeout\_ledgers) |
| `400` | On-chain record after confirmation does not match the session (`status` becomes `"mismatch"`) |
| `404` | Session not found |
| `409` | Session is not in `pending` state |
| `409` | A deposit submission for this session is already in progress |
| `503` | Escrow not configured |

---

### POST /api/escrow/:orderId/release

Build an unsigned release transaction XDR. Only valid after a confirmed deposit.

**Authentication:** `Authorization: Bearer <RELEASE_API_KEY>` (required in production; open in non-production when `RELEASE_API_KEY` is unset)

**Path parameter:** `orderId`

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `merchantAddress` | `string` | ✅ | Must match the merchant recorded in the session |
| `amount` | `string` | ❌ | Positive integer string (token smallest unit) for a partial release; must not exceed the session's remaining amount. Omit to release the full remaining amount |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `unsignedReleaseXdr` | `string` | Base64-encoded unsigned release transaction XDR |
| `networkPassphrase` | `string` | Stellar network passphrase |
| `orderId` | `string` | Order ID |
| `amount` | `string` | Settlement amount encoded into the XDR |
| `remainingAmount` | `string` | Balance still tracked as held before this operation |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `merchantAddress` is not a valid Stellar public key |
| `400` | `amount` is present but invalid or exceeds remaining amount |
| `401` | Missing or wrong Bearer key |
| `403` | `merchantAddress` does not match the session's merchant |
| `404` | Session not found |
| `409` | Session is not in `deposited` state |
| `503` | Escrow not configured; or production with no `RELEASE_API_KEY` set |

---

### POST /api/escrow/:orderId/release/submit

Submit the wallet-signed release XDR to transfer funds from the escrow contract
to the merchant.

**Authentication:** `Authorization: Bearer <RELEASE_API_KEY>` (same requirement as `/release`)

**Path parameter:** `orderId`

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedReleaseXdr` | `string` | ✅ | Wallet-signed release transaction XDR |
| `amount` | `string` | ❌ | Settlement amount the XDR is expected to carry; omit when settling the full remaining amount |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `txHash` | `string` | On-chain transaction hash |
| `status` | `string` | `"fulfilled"` on full release; `"deposited"` on partial release |
| `orderId` | `string` | Order ID |
| `remainingAmount` | `string` | `"0"` on full release; decremented balance on partial release |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `signedReleaseXdr` is missing or empty |
| `400` | XDR fails structural or argument validation, including an amount argument that differs from the requested amount |
| `400` | On-chain status after confirmation is neither `Held` nor `Released` |
| `401` | Missing or wrong Bearer key |
| `404` | Session not found |
| `409` | Session is not in `deposited` state |
| `409` | A release submission for this session is already in progress |
| `503` | Escrow not configured |

---

### POST /api/escrow/:orderId/refund

Build an unsigned refund transaction XDR. Can be initiated by either the payer
or the merchant.

**Authentication:** none

**Path parameter:** `orderId`

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `callerAddress` | `string` | ✅ | Stellar public key of the caller — must be the payer or merchant for this session |
| `amount` | `string` | ❌ | Positive integer string (token smallest unit) for a partial refund; must not exceed the session's remaining amount. Omit to refund the full remaining amount |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `unsignedRefundXdr` | `string` | Base64-encoded unsigned refund transaction XDR |
| `networkPassphrase` | `string` | Stellar network passphrase |
| `orderId` | `string` | Order ID |
| `amount` | `string` | Refund amount encoded into the XDR |
| `remainingAmount` | `string` | Balance still tracked as held before this operation |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `callerAddress` is not a valid Stellar public key |
| `400` | `amount` is present but invalid or exceeds remaining amount |
| `403` | `callerAddress` is neither the payer nor the merchant for this session |
| `404` | Session not found |
| `409` | Session is not in `deposited` state |
| `503` | Escrow not configured |

---

### POST /api/escrow/:orderId/refund/submit

Submit the wallet-signed refund XDR to return funds from the escrow contract to
the payer.

**Authentication:** none

**Path parameter:** `orderId`

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedRefundXdr` | `string` | ✅ | Wallet-signed refund transaction XDR |
| `callerAddress` | `string` | ✅ | Must be the payer or merchant for this session |
| `amount` | `string` | ❌ | Settlement amount the XDR is expected to carry; omit when settling the full remaining amount |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `txHash` | `string` | On-chain transaction hash |
| `status` | `string` | `"refunded"` on full refund; `"deposited"` on partial refund |
| `orderId` | `string` | Order ID |
| `remainingAmount` | `string` | `"0"` on full refund; decremented balance on partial refund |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `signedRefundXdr` is missing or empty |
| `400` | `callerAddress` is not a valid Stellar public key |
| `400` | XDR fails structural or argument validation, including an amount argument that differs from the requested amount |
| `400` | On-chain status after confirmation is neither `Held` nor `Refunded` |
| `403` | `callerAddress` is neither the payer nor the merchant |
| `404` | Session not found |
| `409` | Session is not in `deposited` state |
| `409` | A refund submission for this session is already in progress |
| `503` | Escrow not configured |

---

### POST /api/escrow/:orderId/extend

Build an unsigned `extend_escrow_ttl` transaction XDR. This call only extends the
persistent-storage TTL of the escrow entry; it moves no funds and changes no
status. The session stays `deposited` and the on-chain status stays `Held`.
Callable by either the payer or the merchant.

**Authentication:** none

**Path parameter:** `orderId`

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `callerAddress` | `string` | ✅ | Stellar public key of the caller — must be the payer or merchant for this session; becomes the transaction source account |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `unsignedExtendXdr` | `string` | Base64-encoded unsigned extend transaction XDR |
| `networkPassphrase` | `string` | Stellar network passphrase |
| `orderId` | `string` | Order ID |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `callerAddress` is not a valid Stellar public key |
| `403` | `callerAddress` is neither the payer nor the merchant |
| `404` | Session not found |
| `409` | Session is not in `deposited` state |
| `503` | Escrow not configured |

---

### POST /api/escrow/:orderId/extend/submit

Submit the wallet-signed `extend_escrow_ttl` XDR. Validates that the transaction
carries a single `invokeContract` operation against the session's contract with
method `extend_escrow_ttl`, a single `order_id` argument equal to the session's
order ID, and a transaction source equal to `callerAddress`.

**Authentication:** none

**Path parameter:** `orderId`

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `signedExtendXdr` | `string` | ✅ | Wallet-signed extend transaction XDR (base64) |
| `callerAddress` | `string` | ✅ | Must be the payer or merchant for this session |

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `txHash` | `string` | On-chain transaction hash |
| `status` | `string` | Always `"deposited"` (escrow status unchanged) |
| `orderId` | `string` | Order ID |

**Errors:**

| Status | Condition |
|--------|-----------|
| `400` | `signedExtendXdr` is missing or empty |
| `400` | `callerAddress` is not a valid Stellar public key |
| `400` | XDR fails structural or argument validation |
| `400` | On-chain status after confirmation is not `Held` |
| `403` | `callerAddress` is neither the payer nor the merchant |
| `404` | Session not found |
| `409` | Session is not in `deposited` state |
| `409` | An extend submission for this session is already in progress |
| `503` | Escrow not configured |

---

### GET /api/escrow/:orderId

Read the current session state and the on-chain escrow record.

**Authentication:** none

**Path parameter:** `orderId`

**Response `200 OK`:**

| Field | Type | Description |
|-------|------|-------------|
| `orderId` | `string` | Order ID |
| `status` | `string` | Current session status (see escrow status table) |
| `payerUnlockLedger` | `number` | Ledger after which the payer may self-refund (present only after deposit is confirmed) |
| `onChain` | `object \| null` | On-chain escrow record; `null` if not yet deposited |
| `onChain.payer` | `string` | Payer address recorded on-chain |
| `onChain.merchant` | `string` | Merchant address recorded on-chain |
| `onChain.amount` | `string` | Original deposit amount as a string |
| `onChain.remaining` | `string` | Remaining balance as a string |
| `onChain.token` | `string` | Token contract address recorded on-chain |
| `onChain.status` | `string` | On-chain escrow status: `"Held"`, `"Released"`, or `"Refunded"` |
| `onChain.deposited_at` | `number` | Ledger number when the deposit was confirmed |
| `onChain.timeout_ledgers` | `number` | Timeout ledgers recorded on-chain |
| `reconcileError` | `string \| null` | Non-null when the on-chain record fields do not match the session |
| `session.sessionId` | `string` | Server-assigned session ID |
| `session.payerAddress` | `string` | Payer address from the session |
| `session.merchantAddress` | `string` | Merchant address from the session |
| `session.tokenContractId` | `string` | Token contract ID from the session |
| `session.amount` | `string` | Original deposit amount |
| `session.remainingAmount` | `string` | Remaining amount tracked by the server |
| `session.network` | `string` | `"testnet"` or `"mainnet"` |
| `session.contractId` | `string` | Escrow contract address |
| `session.createdAt` | `string` | ISO 8601 creation timestamp |

**Errors:**

| Status | Condition |
|--------|-----------|
| `404` | Session not found |
| `503` | Escrow not configured |
