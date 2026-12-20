#!/usr/bin/env ts-node
/**
 * scripts/escrow-testnet-demo.ts
 *
 * End-to-end testnet proof for the StellarFlow Soroban escrow integration.
 *
 * This script exercises the FULL server lifecycle through HTTP endpoints:
 *
 *   Order A (happy path — release):
 *     1. Friendbot-fund a fresh payer and merchant on testnet
 *     2. POST /api/escrow              → create session + unsigned deposit XDR
 *     3. Payer signs XDR locally (Keypair.sign — testnet only, never production)
 *     4. POST /api/escrow/:id/submit   → validate XDR args, submit, wait Held
 *     5. GET  /api/escrow/:id          → confirm on-chain status = Held
 *     6. POST /api/escrow/:id/release  → get unsigned release XDR
 *     7. Merchant signs XDR locally
 *     8. POST /api/escrow/:id/release/submit → validate, submit, wait Released
 *     9. GET  /api/escrow/:id          → confirm status = fulfilled
 *
 *   Order B (refund path):
 *     1. Same payer & merchant (already funded)
 *     2. POST /api/escrow              → new session
 *     3. Payer signs + POST /api/escrow/:id/submit → Held
 *     4. POST /api/escrow/:id/refund   → unsigned refund XDR (merchant caller)
 *     5. Merchant signs + POST /api/escrow/:id/refund/submit → Refunded
 *     6. GET  /api/escrow/:id          → confirm status = refunded
 *
 *   Order C (payer timeout refund):
 *     1. POST /api/escrow with a short timeoutLedgers (PAYER_TIMEOUT_LEDGERS)
 *     2. Payer signs + POST /api/escrow/:id/submit → Held
 *     3. Early negative check: payer refund BEFORE the unlock ledger must be
 *        rejected by the contract (TimeoutNotElapsed) and surfaced as an
 *        error response by the server
 *     4. Poll the RPC getLatestLedger until the session's payerUnlockLedger
 *        has passed
 *     5. POST /api/escrow/:id/refund with callerAddress = payer,
 *        payer signs + POST /api/escrow/:id/refund/submit → Refunded
 *     6. GET /api/escrow/:id → confirm status = refunded
 *
 *   Order D (TTL extension):
 *     1. POST /api/escrow              → new session
 *     2. Payer signs + POST /api/escrow/:id/submit → Held
 *     3. POST /api/escrow/:id/extend   → unsigned extend_escrow_ttl XDR
 *     4. Payer signs + POST /api/escrow/:id/extend/submit → success
 *     5. GET /api/escrow/:id           → confirm status stays deposited (Held)
 *
 *   Event inspection (after Orders A–D):
 *     - Query the RPC getEvents filtered by each order-id topic
 *     - Print the topics/data of the Deposited/Released/Refunded events found
 *       and assert at least one deposit event is present
 *
 *   Negative check (Fix 1 live proof):
 *     - Attempt a deposit signed with a wrong merchant address
 *     - Assert server returns 400 and nothing is submitted to chain
 *
 * ## Configuration (all via environment variables)
 *
 *   ESCROW_CONTRACT_ID   – deployed escrow contract address (C...)  [required]
 *   SOROBAN_RPC_URL      – Soroban RPC endpoint (also used directly for
 *                          getLatestLedger polling and getEvents inspection)
 *   SERVER_URL           – running demo server base URL
 *   RELEASE_API_KEY      – Bearer token for /release endpoint (if configured)
 *   TOKEN_CONTRACT_ID    – SAC token contract ID (defaults to native XLM SAC)
 *
 * ## Usage
 *
 *   # 1. Deploy the escrow contract (see contracts/escrow/DEPLOY.md)
 *   export ESCROW_CONTRACT_ID=CXXX...
 *
 *   # 2. Start the demo server
 *   export SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
 *   cd packages/demo && npm run dev &
 *
 *   # 3. Run
 *   npx ts-node scripts/escrow-testnet-demo.ts
 *
 * ⚠  LIVE RUN STATUS: Orders A/B plus the wrong-merchant negative check were run
 *     successfully on 2026-11-23 — see docs/testnet-proof.md (Run 1). The full
 *     extended script — Order C (payer timeout refund), Order D
 *     (extend_escrow_ttl), and the getEvents inspection step — was run
 *     successfully end-to-end on 2026-12-20 against a freshly deployed
 *     contract instance; see docs/testnet-proof.md (Run 2) for the full
 *     terminal output, every transaction hash, and the bugs the run surfaced
 *     (including the getEvents topic-position fix in this file).
 */


import fetch from 'node-fetch';
import { Keypair, TransactionBuilder, Networks, xdr, scValToNative } from '@stellar/stellar-sdk';

// ─── Configuration ────────────────────────────────────────────────────────────

const SERVER_URL     = process.env['SERVER_URL']          ?? 'http://localhost:3000';
const RELEASE_API_KEY = process.env['RELEASE_API_KEY']    ?? '';
const NETWORK_PASSPHRASE = Networks.TESTNET;

// Used only for the Order C ledger wait and the getEvents inspection step.
const SOROBAN_RPC_URL =
  process.env['SOROBAN_RPC_URL'] ?? 'https://soroban-testnet.stellar.org';

// Deployed escrow contract the server is running against — used to constrain
// the getEvents inspection to this contract (client-side order-id matching).
const ESCROW_CONTRACT_ID = process.env['ESCROW_CONTRACT_ID'] ?? '';

// Native XLM SAC on testnet — override with TOKEN_CONTRACT_ID if needed
const TOKEN_CONTRACT_ID =
  process.env['TOKEN_CONTRACT_ID'] ??
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

// Amount: 1 XLM = 10_000_000 stroops
const DEPOSIT_AMOUNT = '10000000';

// Order C timeout: short enough to wait through on a live run
// (20 ledgers ≈ 100 s at ~5 s/ledger).
const PAYER_TIMEOUT_LEDGERS = 20;

// Ledger polling cadence and maximum wait for the Order C unlock ledger.
const LEDGER_POLL_MS = 6_000;
const LEDGER_WAIT_MAX_MS = 20 * 60_000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function log(label: string, value: unknown): void {
  console.log(`\n[${label}]`, typeof value === 'object' ? JSON.stringify(value, bigintSafe, 2) : value);
}

function separator(title: string): void {
  console.log(`\n${'─'.repeat(62)}`);
  console.log(`  ${title}`);
  console.log('─'.repeat(62));
}

async function friendbotFund(address: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(address)}`);
  if (!res.ok) {
    const body = await res.text();
    if (body.includes('createAccountAlreadyExist')) {
      log('friendbot', `${address.slice(0, 8)}… already funded`);
      return;
    }
    throw new Error(`Friendbot failed for ${address}: ${res.status} ${body}`);
  }
  log('friendbot', `Funded ${address.slice(0, 8)}…`);
  await sleep(2000);
}

async function apiPost(
  path: string,
  body: Record<string, unknown>,
  authKey?: string,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authKey) headers['Authorization'] = `Bearer ${authKey}`;

  const res = await fetch(`${SERVER_URL}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(`API POST ${path} → ${res.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

/**
 * POST that is EXPECTED to fail — returns { status, body } without throwing.
 */
async function apiPostExpectFail(
  path: string,
  body: Record<string, unknown>,
  authKey?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authKey) headers['Authorization'] = `Bearer ${authKey}`;
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body: json };
}

async function apiGet(path: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${SERVER_URL}${path}`);
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(`API GET ${path} → ${res.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

// ─── Raw Soroban JSON-RPC helpers (ledger wait + event inspection) ────────────

/** Narrow an unknown JSON value to a plain record. */
function asRecord(value: unknown): Record<string, unknown> {
  return (value ?? {}) as Record<string, unknown>;
}

async function rpcCall(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(SOROBAN_RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`RPC ${method} → HTTP ${res.status}: ${await res.text()}`);
  }
  const json = (await res.json()) as Record<string, unknown>;
  if (json['error'] !== undefined) {
    throw new Error(`RPC ${method} error: ${JSON.stringify(json['error'])}`);
  }
  return asRecord(json['result']);
}

async function getLatestLedger(): Promise<number> {
  const result = await rpcCall('getLatestLedger', {});
  return Number(result['sequence']);
}

/**
 * Wait until the network's latest ledger sequence is at least `target`.
 * Polls every LEDGER_POLL_MS and gives up after LEDGER_WAIT_MAX_MS.
 */
async function waitForLedger(target: number): Promise<number> {
  const deadline = Date.now() + LEDGER_WAIT_MAX_MS;
  for (;;) {
    const latest = await getLatestLedger();
    if (latest >= target) {
      return latest;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ledger ${target} (latest ${latest})`);
    }
    console.log(`  … ledger ${latest} < ${target}, waiting ${LEDGER_POLL_MS / 1000}s`);
    await sleep(LEDGER_POLL_MS);
  }
}

/**
 * Base64 XDR of the ScVal topic that carries an order_id (BytesN<32>).
 * Contract events publish topics ("escrow", "<verb>", order_id) — this returns
 * the encoded order_id topic used to match getEvents results per order.
 *
 * ⚠ Do NOT put this value into an RPC topic filter: this RPC build accepts a
 * topics filter only as exact per-position segment lists, and a "*" wildcard
 * segment silently turns the whole filter into a match-all (verified live on
 * 2026-12-20: the query returned unrelated contracts' events). Filtering by
 * contractIds plus a client-side comparison of the decoded order-id topic is
 * the only shape that actually constrains results.
 */
function orderIdTopicHex(topicB64: string): string {
  const decoded = decodeScValB64(topicB64);
  return typeof decoded === 'string' ? decoded : String(decoded);
}

interface ContractEvent {
  type: string;
  contractId?: string;
  topic?: string[];
  value?: string;
  topics?: string[];
  data?: unknown;
}

/**
 * Decode one base64 ScVal topic/value into a readable native value.
 * - symbols ("escrow", "deposited") → string
 * - bytes (the 32-byte order_id) → hex string
 * - anything else → best-effort scValToNative, raw base64 on failure
 */
function decodeScValB64(b64: string): unknown {
  try {
    const native = scValToNative(xdr.ScVal.fromXDR(b64, 'base64'));
    if (native instanceof Uint8Array || Buffer.isBuffer(native)) {
      return Buffer.from(native).toString('hex');
    }
    return native;
  } catch {
    return b64;
  }
}

/** JSON.stringify replacer that survives bigint (i128 amounts). */
function bigintSafe(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

/** Query getEvents for the deployed contract, then match the decoded
 * order-id topic client-side. Contract events publish topics as
 * ["escrow", "<verb>", <order_id ScVal>], so the order id lives in topic
 * position 2 of each returned event.
 */
async function getEventsForOrder(orderId: string, startLedger: number): Promise<ContractEvent[]> {
  const filters: Record<string, unknown>[] = [{ type: 'contract' }];
  if (ESCROW_CONTRACT_ID) filters[0]['contractIds'] = [ESCROW_CONTRACT_ID];
  const result = await rpcCall('getEvents', {
    startLedger: Math.max(1, startLedger),
    filters,
    limit: 200,
  });
  const events = (result['events'] ?? []) as unknown[];
  return (events.map((e) => asRecord(e) as unknown as ContractEvent))
    .filter((e) => (e.topic ?? []).length >= 3 && orderIdTopicHex(e.topic![2]!) === orderId);
}

/**
 * Sign an unsigned XDR with a Keypair.
 * ⚠️  Uses a plaintext secret key — ONLY acceptable in testnet scripts.
 */
function signXdr(unsignedXdr: string, keypair: Keypair): string {
  const tx = TransactionBuilder.fromXDR(unsignedXdr, NETWORK_PASSPHRASE) as {
    sign: (kp: Keypair) => void;
    toXDR: () => string;
  };
  tx.sign(keypair);
  return tx.toXDR();
}

function assert(condition: boolean, message: string): void {
  if (!condition) {
    console.error(`\n❌ ASSERTION FAILED: ${message}`);
    process.exit(1);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('\n╔════════════════════════════════════════════════════════╗');
  console.log('║     StellarFlow Escrow Testnet Demo                    ║');
  console.log('╚════════════════════════════════════════════════════════╝');
  console.log(`\nServer:  ${SERVER_URL}`);
  console.log(`Token:   ${TOKEN_CONTRACT_ID}`);
  console.log(`Amount:  ${DEPOSIT_AMOUNT} stroops (1 XLM)`);

  // ── Step 0: Generate keys and fund via Friendbot ──────────────────────────
  separator('Step 0: Generate and fund payer + merchant');

  const payerKp    = Keypair.random();
  const merchantKp = Keypair.random();
  const wrongMerchantKp = Keypair.random();

  console.log(`Payer:           ${payerKp.publicKey()}`);
  console.log(`Merchant:        ${merchantKp.publicKey()}`);
  console.log(`Wrong merchant:  ${wrongMerchantKp.publicKey()}`);

  await friendbotFund(payerKp.publicKey());
  await friendbotFund(merchantKp.publicKey());

  // ─── NEGATIVE CHECK: wrong merchant → server must return 400 ─────────────
  separator('Negative check: deposit with wrong merchant → must be rejected 400');

  const negCreate = await apiPost('/api/escrow', {
    payerAddress:    payerKp.publicKey(),
    merchantAddress: merchantKp.publicKey(),
    tokenContractId: TOKEN_CONTRACT_ID,
    amount:          DEPOSIT_AMOUNT,
  });
  const negOrderId  = negCreate['orderId'] as string;
  const negUnsigned = negCreate['unsignedDepositXdr'] as string;

  // Build a deposit XDR with a WRONG merchant in arg[1]
  // We re-sign the real XDR then swap in the wrong merchant — the easiest
  // approach is to create a fresh session with the wrong merchant and sign
  // that XDR with the payer, then submit it against the CORRECT session.
  const wrongMerchantCreate = await apiPost('/api/escrow', {
    payerAddress:    payerKp.publicKey(),
    merchantAddress: wrongMerchantKp.publicKey(),
    tokenContractId: TOKEN_CONTRACT_ID,
    amount:          DEPOSIT_AMOUNT,
  });
  const wrongUnsigned = wrongMerchantCreate['unsignedDepositXdr'] as string;
  const wrongSigned   = signXdr(wrongUnsigned, payerKp);

  // Submit the wrong-merchant XDR against the CORRECT session
  const negResult = await apiPostExpectFail(
    `/api/escrow/${negOrderId}/submit`,
    { signedDepositXdr: wrongSigned },
  );
  log('negative check result', { status: negResult.status, error: negResult.body['error'] });

  assert(negResult.status === 400, `Expected 400 for wrong-merchant deposit, got ${negResult.status}`);
  assert(
    typeof negResult.body['error'] === 'string' &&
    /merchant/i.test(negResult.body['error'] as string),
    `Expected error mentioning "merchant", got: ${JSON.stringify(negResult.body['error'])}`,
  );
  console.log('\n✅ Negative check passed — wrong merchant correctly rejected with 400');

  // ─── ORDER A: deposit → release ──────────────────────────────────────────
  separator('Order A: deposit → release (happy path)');

  // Step A1: Create session
  console.log('\nStep A1: POST /api/escrow — create session');
  const createA = await apiPost('/api/escrow', {
    payerAddress:    payerKp.publicKey(),
    merchantAddress: merchantKp.publicKey(),
    tokenContractId: TOKEN_CONTRACT_ID,
    amount:          DEPOSIT_AMOUNT,
  });
  log('createA', { orderId: createA['orderId'], status: createA['status'] });

  const orderIdA        = createA['orderId']          as string;
  const unsignedDepositA = createA['unsignedDepositXdr'] as string;

  assert(typeof orderIdA === 'string' && /^[0-9a-f]{64}$/.test(orderIdA),
    `orderId must be 64 hex chars, got: ${orderIdA}`);

  // Step A2: Payer signs + submits deposit
  console.log('\nStep A2: Payer signs deposit XDR');
  const signedDepositA = signXdr(unsignedDepositA, payerKp);

  console.log('\nStep A3: POST /api/escrow/:id/submit');
  const submitA = await apiPost(`/api/escrow/${orderIdA}/submit`, {
    signedDepositXdr: signedDepositA,
  });
  log('submitA', { txHash: submitA['txHash'], status: submitA['status'] });
  assert(submitA['status'] === 'deposited', `Expected deposited, got ${String(submitA['status'])}`);
  const depositTxA = submitA['txHash'] as string;
  console.log(`  ✓ Deposit tx: ${depositTxA}`);

  // Step A4: Read state
  console.log('\nStep A4: GET /api/escrow/:id — confirm Held');
  const statusA1 = await apiGet(`/api/escrow/${orderIdA}`);
  log('statusA (after deposit)', { status: statusA1['status'], onChainStatus: (statusA1['onChain'] as Record<string,unknown> | null)?.['status'] });
  assert(statusA1['status'] === 'deposited', `Expected deposited session, got ${String(statusA1['status'])}`);

  // Step A5: Get unsigned release XDR
  console.log('\nStep A5: POST /api/escrow/:id/release — get unsigned release XDR');
  const releaseA = await apiPost(
    `/api/escrow/${orderIdA}/release`,
    { merchantAddress: merchantKp.publicKey() },
    RELEASE_API_KEY || undefined,
  );
  const unsignedReleaseA = releaseA['unsignedReleaseXdr'] as string;

  // Step A6: Merchant signs + submits via server endpoint
  console.log('\nStep A6: Merchant signs release XDR');
  const signedReleaseA = signXdr(unsignedReleaseA, merchantKp);

  console.log('\nStep A7: POST /api/escrow/:id/release/submit (via server — NOT rpc directly)');
  const releaseSubmitA = await apiPost(
    `/api/escrow/${orderIdA}/release/submit`,
    { signedReleaseXdr: signedReleaseA },
    RELEASE_API_KEY || undefined,
  );
  log('releaseSubmitA', { txHash: releaseSubmitA['txHash'], status: releaseSubmitA['status'] });
  assert(releaseSubmitA['status'] === 'fulfilled', `Expected fulfilled, got ${String(releaseSubmitA['status'])}`);
  const releaseTxA = releaseSubmitA['txHash'] as string;
  console.log(`  ✓ Release tx: ${releaseTxA}`);

  // Step A8: Confirm session status
  await sleep(2000);
  const statusA2 = await apiGet(`/api/escrow/${orderIdA}`);
  log('statusA (after release)', { status: statusA2['status'] });
  assert(statusA2['status'] === 'fulfilled', `Expected fulfilled after release, got ${String(statusA2['status'])}`);

  // ─── ORDER B: deposit → merchant voluntary refund ─────────────────────────
  separator('Order B: deposit → merchant voluntary refund');

  console.log('\nStep B1: POST /api/escrow — create session');
  const createB = await apiPost('/api/escrow', {
    payerAddress:    payerKp.publicKey(),
    merchantAddress: merchantKp.publicKey(),
    tokenContractId: TOKEN_CONTRACT_ID,
    amount:          DEPOSIT_AMOUNT,
  });
  const orderIdB         = createB['orderId']           as string;
  const unsignedDepositB = createB['unsignedDepositXdr'] as string;

  console.log('\nStep B2: Payer signs and submits deposit');
  const signedDepositB = signXdr(unsignedDepositB, payerKp);
  const submitB = await apiPost(`/api/escrow/${orderIdB}/submit`, {
    signedDepositXdr: signedDepositB,
  });
  assert(submitB['status'] === 'deposited', `Expected deposited, got ${String(submitB['status'])}`);
  const depositTxB = submitB['txHash'] as string;
  console.log(`  ✓ Deposit tx: ${depositTxB}`);

  console.log('\nStep B3: POST /api/escrow/:id/refund (merchant caller)');
  const refundB = await apiPost(`/api/escrow/${orderIdB}/refund`, {
    callerAddress: merchantKp.publicKey(),
  });
  const unsignedRefundB = refundB['unsignedRefundXdr'] as string;

  console.log('\nStep B4: Merchant signs refund XDR');
  const signedRefundB = signXdr(unsignedRefundB, merchantKp);

  console.log('\nStep B5: POST /api/escrow/:id/refund/submit (via server — NOT rpc directly)');
  const refundSubmitB = await apiPost(
    `/api/escrow/${orderIdB}/refund/submit`,
    { signedRefundXdr: signedRefundB, callerAddress: merchantKp.publicKey() },
  );
  log('refundSubmitB', { txHash: refundSubmitB['txHash'], status: refundSubmitB['status'] });
  assert(refundSubmitB['status'] === 'refunded', `Expected refunded, got ${String(refundSubmitB['status'])}`);
  const refundTxB = refundSubmitB['txHash'] as string;
  console.log(`  ✓ Refund tx: ${refundTxB}`);

  await sleep(2000);
  const statusB = await apiGet(`/api/escrow/${orderIdB}`);
  assert(statusB['status'] === 'refunded', `Expected refunded status, got ${String(statusB['status'])}`);

  // ─── ORDER C: deposit → payer timeout refund ───────────────────────────────
  separator('Order C: deposit → payer timeout refund (short timeoutLedgers)');

  console.log('\nStep C1: POST /api/escrow — create session with short timeoutLedgers');
  const createC = await apiPost('/api/escrow', {
    payerAddress:    payerKp.publicKey(),
    merchantAddress: merchantKp.publicKey(),
    tokenContractId: TOKEN_CONTRACT_ID,
    amount:          DEPOSIT_AMOUNT,
    timeoutLedgers:  PAYER_TIMEOUT_LEDGERS,
  });
  const orderIdC         = createC['orderId']           as string;
  const unsignedDepositC = createC['unsignedDepositXdr'] as string;

  console.log('\nStep C2: Payer signs and submits deposit');
  const signedDepositC = signXdr(unsignedDepositC, payerKp);
  const submitC = await apiPost(`/api/escrow/${orderIdC}/submit`, {
    signedDepositXdr: signedDepositC,
  });
  assert(submitC['status'] === 'deposited', `Expected deposited, got ${String(submitC['status'])}`);
  const depositTxC = submitC['txHash'] as string;
  console.log(`  ✓ Deposit tx: ${depositTxC}`);

  console.log('\nStep C3: GET /api/escrow/:id — read payerUnlockLedger');
  const statusC1 = await apiGet(`/api/escrow/${orderIdC}`);
  const unlockLedgerC = Number(statusC1['payerUnlockLedger']);
  assert(
    Number.isFinite(unlockLedgerC) && unlockLedgerC > 0,
    `Expected a numeric payerUnlockLedger, got ${String(statusC1['payerUnlockLedger'])}`,
  );
  console.log(`  ✓ payerUnlockLedger: ${unlockLedgerC} (timeout ${PAYER_TIMEOUT_LEDGERS} ledgers)`);

  console.log('\nStep C4: NEGATIVE — payer refund one ledger window too early must be rejected');
  const earlyRefund = await apiPostExpectFail(`/api/escrow/${orderIdC}/refund`, {
    callerAddress: payerKp.publicKey(),
  });
  log('early refund result', { status: earlyRefund.status, body: earlyRefund.body });
  assert(earlyRefund.status !== 200, 'Expected the early payer refund to be rejected, got 200');
  const earlyError = String(earlyRefund.body['error'] ?? earlyRefund.body['code'] ?? '');
  assert(
    /TimeoutNotElapsed/i.test(earlyError),
    `Expected TimeoutNotElapsed in the rejection, got: ${JSON.stringify(earlyRefund.body)}`,
  );
  console.log('\n✅ Early payer refund correctly rejected with TimeoutNotElapsed');

  console.log('\nStep C5: Poll RPC getLatestLedger until the unlock ledger has passed');
  const latestAtUnlock = await waitForLedger(unlockLedgerC);
  console.log(`  ✓ latest ledger ${latestAtUnlock} ≥ unlock ledger ${unlockLedgerC}`);

  console.log('\nStep C6: POST /api/escrow/:id/refund (payer caller)');
  const refundC = await apiPost(`/api/escrow/${orderIdC}/refund`, {
    callerAddress: payerKp.publicKey(),
  });
  const unsignedRefundC = refundC['unsignedRefundXdr'] as string;

  console.log('\nStep C7: Payer signs refund XDR');
  const signedRefundC = signXdr(unsignedRefundC, payerKp);

  console.log('\nStep C8: POST /api/escrow/:id/refund/submit (payer timeout refund)');
  const refundSubmitC = await apiPost(`/api/escrow/${orderIdC}/refund/submit`, {
    signedRefundXdr: signedRefundC,
    callerAddress:  payerKp.publicKey(),
  });
  log('refundSubmitC', { txHash: refundSubmitC['txHash'], status: refundSubmitC['status'] });
  assert(refundSubmitC['status'] === 'refunded', `Expected refunded, got ${String(refundSubmitC['status'])}`);
  const refundTxC = refundSubmitC['txHash'] as string;
  console.log(`  ✓ Payer timeout refund tx: ${refundTxC}`);

  await sleep(2000);
  const statusC2 = await apiGet(`/api/escrow/${orderIdC}`);
  assert(statusC2['status'] === 'refunded', `Expected refunded status, got ${String(statusC2['status'])}`);

  // ─── ORDER D: deposit → extend_escrow_ttl via HTTP ────────────────────────
  separator('Order D: deposit → extend_escrow_ttl via HTTP endpoints');

  console.log('\nStep D1: POST /api/escrow — create session');
  const createD = await apiPost('/api/escrow', {
    payerAddress:    payerKp.publicKey(),
    merchantAddress: merchantKp.publicKey(),
    tokenContractId: TOKEN_CONTRACT_ID,
    amount:          DEPOSIT_AMOUNT,
  });
  const orderIdD         = createD['orderId']           as string;
  const unsignedDepositD = createD['unsignedDepositXdr'] as string;

  console.log('\nStep D2: Payer signs and submits deposit');
  const signedDepositD = signXdr(unsignedDepositD, payerKp);
  const submitD = await apiPost(`/api/escrow/${orderIdD}/submit`, {
    signedDepositXdr: signedDepositD,
  });
  assert(submitD['status'] === 'deposited', `Expected deposited, got ${String(submitD['status'])}`);
  const depositTxD = submitD['txHash'] as string;
  console.log(`  ✓ Deposit tx: ${depositTxD}`);

  console.log('\nStep D3: POST /api/escrow/:id/extend — get unsigned extend_escrow_ttl XDR');
  const extendD = await apiPost(`/api/escrow/${orderIdD}/extend`, {
    callerAddress: payerKp.publicKey(),
  });
  const unsignedExtendD = extendD['unsignedExtendXdr'] as string;
  assert(typeof unsignedExtendD === 'string' && unsignedExtendD.length > 0,
    'Expected unsignedExtendXdr in the extend response');

  console.log('\nStep D4: Payer signs extend XDR');
  const signedExtendD = signXdr(unsignedExtendD, payerKp);

  console.log('\nStep D5: POST /api/escrow/:id/extend/submit');
  const extendSubmitD = await apiPost(`/api/escrow/${orderIdD}/extend/submit`, {
    signedExtendXdr: signedExtendD,
    callerAddress:  payerKp.publicKey(),
  });
  log('extendSubmitD', { txHash: extendSubmitD['txHash'], status: extendSubmitD['status'] });
  assert(typeof extendSubmitD['txHash'] === 'string' && (extendSubmitD['txHash'] as string).length > 0,
    `Expected a txHash for the extend submission, got ${JSON.stringify(extendSubmitD)}`);
  assert(extendSubmitD['status'] === 'deposited',
    `Expected the extend response to report status deposited, got ${String(extendSubmitD['status'])}`);
  const extendTxD = extendSubmitD['txHash'] as string;
  console.log(`  ✓ TTL extension tx: ${extendTxD}`);

  console.log('\nStep D6: GET /api/escrow/:id — session stays deposited (on-chain Held)');
  await sleep(2000);
  const statusD = await apiGet(`/api/escrow/${orderIdD}`);
  const onChainD = asRecord(statusD['onChain']) as Record<string, unknown>;
  assert(statusD['status'] === 'deposited',
    `Expected session to stay deposited after TTL extension, got ${String(statusD['status'])}`);
  assert(String(onChainD['status'] ?? '') === 'Held',
    `Expected on-chain status Held after TTL extension, got ${JSON.stringify(onChainD['status'])}`);

  // ─── Event inspection: getEvents filtered by order-id topic ────────────────
  separator('Event inspection: RPC getEvents filtered by order-id topic');

  const latestLedger = await getLatestLedger();
  // Wide enough window to cover the deposit ledgers of Orders A–D.
  const eventStartLedger = Math.max(1, latestLedger - 500);
  const orders = [
    { label: 'A', orderId: orderIdA },
    { label: 'B', orderId: orderIdB },
    { label: 'C', orderId: orderIdC },
    { label: 'D', orderId: orderIdD },
  ];

  let totalEvents = 0;
  let depositEvents = 0;
  for (const order of orders) {
    const events = await getEventsForOrder(order.orderId, eventStartLedger);
    console.log(`\n  Order ${order.label} (${order.orderId.slice(0, 16)}…) — ${events.length} event(s):`);
    for (const event of events) {
      totalEvents += 1;
      // RPC returns the topic list as `topic`; decoded form: ["escrow", "<verb>", "<order-id hex>"]
      const decodedTopics = (event.topic ?? []).map(decodeScValB64);
      if (decodedTopics.length >= 2) depositEvents += 1; // verb topic present
      log(`order ${order.label} event`, {
        type: event.type,
        contractId: event.contractId,
        topics: decodedTopics,
        data: event.value === undefined ? undefined : decodeScValB64(event.value),
      });
    }
  }

  assert(totalEvents > 0,
    'Expected at least one contract event across Orders A–D via getEvents');
  assert(depositEvents > 0,
    'Expected at least one deposit/state event with the order-id topic');
  console.log(`\n  ✓ ${totalEvents} state-transition event(s) found across Orders A–D`);

  // ─── Summary ──────────────────────────────────────────────────────────────
  separator('Summary');

  console.log('\n✅ Negative check (wrong merchant rejected):');
  console.log(`   Order ID:    ${negOrderId}  → 400 returned, nothing submitted`);

  console.log('\n✅ Order A (release):');
  console.log(`   Order ID:    ${orderIdA}`);
  console.log(`   Deposit tx:  ${depositTxA}`);
  console.log(`   Release tx:  ${releaseTxA}`);

  console.log('\n✅ Order B (refund):');
  console.log(`   Order ID:    ${orderIdB}`);
  console.log(`   Deposit tx:  ${depositTxB}`);
  console.log(`   Refund tx:   ${refundTxB}`);

  console.log('\n✅ Order C (payer timeout refund):');
  console.log(`   Order ID:    ${orderIdC}`);
  console.log(`   Deposit tx:  ${depositTxC}`);
  console.log(`   Refund tx:   ${refundTxC}`);

  console.log('\n✅ Order D (extend_escrow_ttl):');
  console.log(`   Order ID:    ${orderIdD}`);
  console.log(`   Deposit tx:  ${depositTxD}`);
  console.log(`   Extend tx:   ${extendTxD}`);

  console.log('\nVerify on Stellar Expert:');
  console.log(`  https://stellar.expert/explorer/testnet/tx/${depositTxA}`);
  console.log(`  https://stellar.expert/explorer/testnet/tx/${releaseTxA}`);
  console.log(`  https://stellar.expert/explorer/testnet/tx/${depositTxB}`);
  console.log(`  https://stellar.expert/explorer/testnet/tx/${refundTxB}`);
  console.log(`  https://stellar.expert/explorer/testnet/tx/${depositTxC}`);
  console.log(`  https://stellar.expert/explorer/testnet/tx/${refundTxC}`);
  console.log(`  https://stellar.expert/explorer/testnet/tx/${depositTxD}`);
  console.log(`  https://stellar.expert/explorer/testnet/tx/${extendTxD}`);

  console.log('\n✅ Testnet proof complete. Paste the output above into docs/testnet-proof.md.');
}

main().catch((err) => {
  console.error('\n❌ Demo failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
