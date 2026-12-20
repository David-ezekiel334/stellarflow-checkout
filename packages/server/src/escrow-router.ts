/**
 * escrow-router.ts
 *
 * Express router exposing the StellarFlow Escrow Checkout API.
 *
 * Endpoints:
 *   POST /api/escrow                          Create session + unsigned deposit XDR
 *   POST /api/escrow/:orderId/submit          Submit wallet-signed deposit XDR
 *   POST /api/escrow/:orderId/release         Return unsigned release XDR
 *   POST /api/escrow/:orderId/release/submit  Submit wallet-signed release XDR
 *   POST /api/escrow/:orderId/refund          Return unsigned refund XDR
 *   POST /api/escrow/:orderId/refund/submit   Submit wallet-signed refund XDR
 *   POST /api/escrow/:orderId/extend          Return unsigned extend_escrow_ttl XDR
 *   POST /api/escrow/:orderId/extend/submit   Submit wallet-signed extend_escrow_ttl XDR
 *   GET  /api/escrow/:orderId                 Read on-chain + session state
 *
 * ## Non-custodial design
 *
 * The server NEVER holds or sees private keys on the normal request path.
 * Every state-changing operation follows the unsigned→sign→submit pattern:
 *   1. Server builds and returns UNSIGNED XDR (no key needed).
 *   2. Wallet signs the XDR (off-server, in user's wallet).
 *   3. Caller POSTs signed XDR to the /submit endpoint.
 *
 * ## XDR validation — what the server checks
 *
 * For deposit /submit:
 *   1. Parseable as Transaction (not FeeBump)
 *   2. Exactly one operation of type invokeHostFunction
 *   3. HostFunction type is invokeContract (not uploadContractWasm/createContract)
 *   4. Operation has no separate source account OR its source == payerAddress
 *   5. Transaction source account == session.payerAddress
 *   6. Invoked contract ID == session.contractId
 *   7. Method name == "deposit"
 *   8. arg[0] (payer)    == session.payerAddress
 *   9. arg[1] (merchant) == session.merchantAddress
 *  10. arg[2] (amount)   == BigInt(session.amount) (exact bigint comparison)
 *  11. arg[3] (token)    == session.tokenContractId
 *  12. arg[4] (order_id) == session.orderId bytes (exact 32-byte comparison)
 *  13. arg[5] (timeout)  == session.requestedTimeoutLedgers (exact u32 comparison)
 *
 * After on-chain confirmation, getEscrow() is called and payer/merchant/amount/token
 * are verified against the session before setting status to 'deposited'. Mismatch
 * sets a terminal 'mismatch' status.
 *
 * For release /submit:
 *   Same structural checks (1–7), method == "release", arg[0] == session.orderId,
 *   arg[1] (amount) == the requested settlement amount (exact bigint) and
 *   <= session.remainingAmount, tx source == session.merchantAddress.
 *
 * For refund /submit:
 *   Same structural checks (1–7), method == "refund", arg[0] == session.orderId,
 *   arg[1] == callerAddress (payer or merchant), arg[2] (amount) == the
 *   requested settlement amount (exact bigint) and <= session.remainingAmount,
 *   tx source == callerAddress.
 *
 * ## Partial settlement
 *
 * POST /release and POST /refund accept an optional `amount` string validated
 * exactly like the deposit amount (positive integer string) and additionally
 * `<= session.remainingAmount`; omitting it settles the full remaining amount.
 * After a confirmed partial operation the session stays `deposited` with a
 * decremented `remainingAmount`; the terminal statuses (`fulfilled` /
 * `refunded`) are mapped only when the on-chain record reports Released /
 * Refunded.
 *
 * For extend /submit:
 *   Same structural checks (1–7), method == "extend_escrow_ttl",
 *   arg[0] == session.orderId, tx source == callerAddress (payer or merchant).
 *   The call only extends the escrow entry's storage TTL; the on-chain escrow
 *   status stays Held and the session status stays 'deposited'.
 *
 * ## Configuration
 *
 * Required env vars (see packages/demo/.env.example):
 *   ESCROW_CONTRACT_ID  — deployed escrow contract Stellar address (C...)
 *   SOROBAN_RPC_URL     — Soroban RPC endpoint
 *
 * If ESCROW_CONTRACT_ID is unset, all escrow endpoints return 503.
 */

import { Router, type Request, type Response } from 'express';
import { TransactionBuilder, StrKey, scValToNative } from '@stellar/stellar-sdk';
import { NETWORK_PASSPHRASES } from '@stellarflow/core';
import type { StellarNetwork } from '@stellarflow/core';
import {
  EscrowClient,
  EscrowClientError,
  EscrowRpcError,
  HttpSorobanRpcClient,
  SOROBAN_RPC_URLS,
  generateOrderId,
  escrowRecordToSessionStatus,
  type EscrowCheckoutSession,
  type SorobanRpcClient,
} from './escrow-session';
import { timingSafeEqualStrings } from './auth';

// ─── Shared error helper ───────────────────────────────────────────────────────

/**
 * Send a uniform API error envelope.
 *
 * Shape: { error: string, code?: string, detail?: object }
 *
 * `code` carries a machine-readable category (contract error name, RPC error
 * kind, or any other discriminant). `detail` carries structured extras
 * previously returned as top-level keys (e.g. { txHash, status }).
 * HTTP status codes are unchanged.
 */
function sendApiError(
  res: Response,
  status: number,
  message: string,
  code?: string,
  detail?: Record<string, unknown>,
): void {
  const body: { error: string; code?: string; detail?: Record<string, unknown> } = { error: message };
  if (code !== undefined) body.code = code;
  if (detail !== undefined) body.detail = detail;
  res.status(status).json(body);
}

// ─── Session store abstraction ──────────────────────────────────────────────────

/**
 * EscrowSessionStore is the persistence contract for escrow checkout
 * sessions. The router awaits every call, so implementations may be
 * synchronous (in-memory) or backed by a database.
 *
 * Contract notes for persistent implementations (see SqliteEscrowSessionStore):
 * - Amounts are bigint strings and MUST be stored losslessly (SQLite TEXT).
 * - `create` assigns the sessionId and the cryptographically random orderId;
 *   the sessionId counter must be seeded from the highest stored value so a
 *   restart never re-issues a session id.
 * - `update` merges a partial patch into the stored session; updating an
 *   unknown orderId is a no-op (matching the in-memory Map behaviour).
 */
export interface EscrowSessionStore {
  create(
    params: Omit<
      EscrowCheckoutSession,
      'sessionId' | 'orderId' | 'status' | 'createdAt' | 'remainingAmount'
    >,
  ): Promise<EscrowCheckoutSession>;
  get(orderId: string): Promise<EscrowCheckoutSession | undefined>;
  update(orderId: string, updates: Partial<EscrowCheckoutSession>): Promise<void>;
  delete(orderId: string): Promise<void>;
}

/**
 * InMemoryEscrowSessionStore keeps escrow sessions in a per-router Map.
 * Instantiated per createEscrowRouter call so test routers don't share state.
 * A restart loses every session; the on-chain escrow record itself is
 * unaffected — use SqliteEscrowSessionStore (ESCROW_SESSION_STORE=sqlite)
 * when sessions must survive restarts.
 */
export class InMemoryEscrowSessionStore implements EscrowSessionStore {
  private readonly sessions = new Map<string, EscrowCheckoutSession>();
  private counter = 0n;

  async create(
    params: Omit<
      EscrowCheckoutSession,
      'sessionId' | 'orderId' | 'status' | 'createdAt' | 'remainingAmount'
    >,
  ): Promise<EscrowCheckoutSession> {
    this.counter += 1n;
    const sessionId = this.counter.toString();
    const orderId = generateOrderId();
    const session: EscrowCheckoutSession = {
      ...params,
      sessionId,
      orderId,
      // Nothing has been released or refunded yet, so the full deposit amount
      // is still held on-chain.
      remainingAmount: params.amount,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    this.sessions.set(orderId, session);
    return session;
  }

  async get(orderId: string): Promise<EscrowCheckoutSession | undefined> {
    return this.sessions.get(orderId);
  }

  async update(orderId: string, updates: Partial<EscrowCheckoutSession>): Promise<void> {
    const session = this.sessions.get(orderId);
    if (session) {
      this.sessions.set(orderId, { ...session, ...updates });
    }
  }

  async delete(orderId: string): Promise<void> {
    this.sessions.delete(orderId);
  }
}

// ─── Router options ───────────────────────────────────────────────────────────

export interface EscrowRouterOptions {
  rpcClient?: SorobanRpcClient;
  contractId?: string;
  network: StellarNetwork;
  /**
   * If set, POST /release and POST /release/submit require
   * `Authorization: Bearer <releaseApiKey>`.
   */
  releaseApiKey?: string;
  defaultTimeoutLedgers?: number;
  /** Inject a custom session store (in-memory or SQLite) for testing or persistence. If omitted, a fresh in-memory store is created. */
  sessionStore?: EscrowSessionStore;
  /**
   * When set, only these merchant Stellar addresses (G...) are accepted by
   * POST /api/escrow. Requests naming any other merchant are rejected with
   * 403 MERCHANT_NOT_ALLOWED before a session is created.
   */
  allowedMerchantAddresses?: string[];
  /**
   * When set, only these token contract addresses (C...) are accepted by
   * POST /api/escrow. Requests naming any other token are rejected with
   * 403 TOKEN_NOT_ALLOWED before a session is created.
   */
  allowedTokenContractIds?: string[];
}

const MIN_TIMEOUT_LEDGERS = 1;
const MAX_TIMEOUT_LEDGERS = 6_307_200;

// ─── Settlement amount validation ────────────────────────────────────────────

/**
 * Resolve the amount for a release/refund request.
 *
 * `raw` is the optional `amount` field of the request body. When omitted the
 * full remaining amount is settled. When present it is validated exactly like
 * the deposit amount — a positive integer string in the token's smallest unit —
 * and additionally must not exceed the session's remaining amount.
 */
function resolveSettlementAmount(
  raw: unknown,
  session: EscrowCheckoutSession,
): { ok: true; amount: string } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, amount: session.remainingAmount };
  }
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || BigInt(raw) <= 0n) {
    return { ok: false, error: 'amount must be a positive integer string (token smallest unit), or omitted to settle the full remaining amount' };
  }
  if (BigInt(raw) > BigInt(session.remainingAmount)) {
    return {
      ok: false,
      error: `amount must not exceed the session's remaining amount (${session.remainingAmount}); omit it to settle the full remaining amount`,
    };
  }
  return { ok: true, amount: raw };
}

// ─── Router factory ───────────────────────────────────────────────────────────

export function createEscrowRouter(opts: EscrowRouterOptions): Router {
  const router = Router();
  const { network, releaseApiKey, defaultTimeoutLedgers = 0 } = opts;

  const contractId = opts.contractId;
  const isConfigured = !!contractId;

  const rpcClient: SorobanRpcClient =
    opts.rpcClient ??
    new HttpSorobanRpcClient(SOROBAN_RPC_URLS[network], network);

  const escrowClient = isConfigured
    ? new EscrowClient({ rpcClient, contractId: contractId!, network })
    : null;

  const networkPassphrase = NETWORK_PASSPHRASES[network];
  const store = opts.sessionStore ?? new InMemoryEscrowSessionStore();

  /**
   * In-flight guard: set of orderIds currently being submitted to chain.
   * Prevents concurrent duplicate submissions without leaving sessions in
   * a stuck 'failed' state if the process crashes mid-submit.
   */
  const inFlight = new Set<string>();

  // ─── Guards ──────────────────────────────────────────────────────────────

  function notConfigured(res: Response): boolean {
    if (!isConfigured || !escrowClient) {
      sendApiError(res, 503, 'Escrow checkout is not configured. Set ESCROW_CONTRACT_ID and SOROBAN_RPC_URL.');
      return true;
    }
    return false;
  }

  function requireReleaseAuth(req: Request, res: Response): boolean {
    const isProd = process.env['NODE_ENV'] === 'production';

    if (!releaseApiKey) {
      if (isProd) {
        sendApiError(
          res,
          503,
          'Release/refund endpoints require RELEASE_API_KEY in production. Set the RELEASE_API_KEY environment variable.',
        );
        return true;
      }
      return false;
    }

    const auth = req.headers['authorization'];
    const provided = auth?.startsWith('Bearer ') ? auth.slice(7) : '';

    if (!timingSafeEqualStrings(releaseApiKey, provided)) {
      sendApiError(res, 401, 'Unauthorized');
      return true;
    }
    return false;
  }

  // ─── Error mapper ─────────────────────────────────────────────────────────

  function handleEscrowError(err: unknown, res: Response, context: string): void {
    if (err instanceof EscrowClientError) {
      const statusMap: Record<number, number> = {
        1: 409, 2: 404, 3: 409, 4: 409, 5: 403, 6: 403, 7: 409,
        // deposit input-validation errors (escrow contract hardening):
        8: 400, 9: 400, 10: 400,
      };
      sendApiError(
        res,
        statusMap[err.code] ?? 400,
        `Contract error: ${err.codeName} (code ${err.code})`,
        err.codeName,
      );
      return;
    }
    if (err instanceof EscrowRpcError) {
      const kindMap: Record<EscrowRpcError['kind'], number> = {
        SIMULATION_FAILED: 400, SEND_FAILED: 502, TX_FAILED: 400,
        POLL_TIMEOUT: 504, INVALID_XDR: 400, NETWORK_ERROR: 502,
      };
      sendApiError(
        res,
        kindMap[err.kind] ?? 502,
        `RPC error [${err.kind}]: ${err.detail ?? err.message}`,
        err.kind,
      );
      return;
    }
    console.error(`[escrow] ${context} unexpected error:`, err);
    sendApiError(res, 500, 'Internal server error');
  }

  // ─── POST /api/escrow ─────────────────────────────────────────────────────

  router.post('/escrow', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    try {
      const { payerAddress, merchantAddress, tokenContractId, amount, timeoutLedgers } =
        req.body as Record<string, unknown>;

      if (typeof payerAddress !== 'string' || !StrKey.isValidEd25519PublicKey(payerAddress)) {
        sendApiError(res, 400, 'payerAddress must be a valid Stellar public key (G...)');
        return;
      }
      if (typeof merchantAddress !== 'string' || !StrKey.isValidEd25519PublicKey(merchantAddress)) {
        sendApiError(res, 400, 'merchantAddress must be a valid Stellar public key (G...)');
        return;
      }
      // Reject self-escrow: payer and merchant must be different addresses.
      // The contract also rejects this with SameParty (code 9); validate early
      // so the session is never created and no XDR is built.
      if (payerAddress === merchantAddress) {
        sendApiError(res, 400, 'payerAddress and merchantAddress must not be the same address');
        return;
      }
      if (typeof tokenContractId !== 'string' || !StrKey.isValidContract(tokenContractId)) {
        sendApiError(res, 400, 'tokenContractId must be a valid Stellar contract address (C...)');
        return;
      }
      if (typeof amount !== 'string' || !/^\d+$/.test(amount) || BigInt(amount) <= 0n) {
        sendApiError(res, 400, 'amount must be a positive integer string (token smallest unit)');
        return;
      }
      let effectiveTimeout = defaultTimeoutLedgers;
      if (timeoutLedgers !== undefined) {
        if (typeof timeoutLedgers !== 'number' || !Number.isInteger(timeoutLedgers) ||
          timeoutLedgers < MIN_TIMEOUT_LEDGERS || timeoutLedgers > MAX_TIMEOUT_LEDGERS) {
          sendApiError(res, 400, `timeoutLedgers must be an integer between ${MIN_TIMEOUT_LEDGERS} and ${MAX_TIMEOUT_LEDGERS}`);
          return;
        }
        effectiveTimeout = timeoutLedgers as number;
      }

      // Create session (assigns random orderId)
      const session = await store.create({
        payerAddress,
        merchantAddress,
        tokenContractId,
        amount,
        requestedTimeoutLedgers: effectiveTimeout,
        network,
        contractId: contractId!,
      });

      // Build unsigned XDR. If this fails, remove the orphan session.
      let unsignedXdr: string;
      let passphrase: string;
      try {
        const result = await escrowClient!.buildDepositXdr(
          payerAddress, merchantAddress, BigInt(amount), tokenContractId,
          session.orderId, effectiveTimeout,
        );
        unsignedXdr = result.unsignedXdr;
        passphrase = result.networkPassphrase;
      } catch (err) {
        await store.delete(session.orderId);
        throw err;
      }

      res.status(201).json({
        orderId: session.orderId,
        sessionId: session.sessionId,
        status: session.status,
        unsignedDepositXdr: unsignedXdr,
        networkPassphrase: passphrase,
        createdAt: session.createdAt,
      });
    } catch (err) {
      handleEscrowError(err, res, 'POST /escrow');
    }
  });

  // ─── POST /api/escrow/:orderId/submit ─────────────────────────────────────

  router.post('/escrow/:orderId/submit', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    try {
      const { orderId } = req.params;
      const { signedDepositXdr } = req.body as Record<string, unknown>;

      if (typeof signedDepositXdr !== 'string' || !signedDepositXdr) {
        sendApiError(res, 400, 'signedDepositXdr is required');
        return;
      }

      const session = await store.get(orderId ?? '');
      if (!session) {
        sendApiError(res, 404, 'Escrow session not found');
        return;
      }
      if (session.status !== 'pending') {
        sendApiError(res, 409, `Session is ${session.status}, not pending`);
        return;
      }

      // In-flight guard: prevent concurrent duplicate submits
      if (inFlight.has(orderId)) {
        sendApiError(res, 409, 'Deposit submission already in progress for this session');
        return;
      }

      // Parse XDR
      let tx: import('@stellar/stellar-sdk').Transaction;
      try {
        const parsed = TransactionBuilder.fromXDR(signedDepositXdr, networkPassphrase);
        if (!('operations' in parsed)) {
          sendApiError(res, 400, 'FeeBump transactions are not accepted');
          return;
        }
        tx = parsed as import('@stellar/stellar-sdk').Transaction;
      } catch {
        sendApiError(res, 400, 'Invalid transaction XDR');
        return;
      }

      // Validate the deposit arguments
      const depositValidationError = validateDepositArgs(tx, session, networkPassphrase);
      if (depositValidationError) {
        sendApiError(res, 400, depositValidationError);
        return;
      }

      // In-flight: mark before async submit, clear in finally
      inFlight.add(orderId);
      let txHash: string;
      try {
        const result = await rpcClient.submitSignedTx({ signedXdr: signedDepositXdr, networkPassphrase });
        txHash = result.txHash;
      } catch (err) {
        inFlight.delete(orderId);
        throw err;
      }
      inFlight.delete(orderId);

      // Post-confirmation on-chain verification (Fix 1c)
      // Read the on-chain record and verify it matches the session before
      // marking deposited. If getEscrow throws (e.g. POLL_TIMEOUT from RPC),
      // the outer catch handles it — session stays pending for retry.
      const record = await escrowClient!.getEscrow(session.orderId);
      const mismatch = verifyOnChainRecord(record, session);
      if (mismatch) {
        await store.update(orderId, { status: 'mismatch' });
        sendApiError(res, 400, `On-chain record does not match session: ${mismatch}`, undefined, { txHash, status: 'mismatch' });
        return;
      }

      await store.update(orderId, {
        status: 'deposited',
        payerUnlockLedger: record.deposited_at + record.timeout_ledgers,
        remainingAmount: record.remaining.toString(),
      });
      res.json({ txHash, status: 'deposited', orderId });
    } catch (err) {
      inFlight.delete(req.params.orderId ?? '');
      handleEscrowError(err, res, 'POST /escrow/:orderId/submit');
    }
  });

  // ─── POST /api/escrow/:orderId/release ────────────────────────────────────

  router.post('/escrow/:orderId/release', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    if (requireReleaseAuth(req, res)) return;
    try {
      const { orderId } = req.params;
      const { merchantAddress } = req.body as Record<string, unknown>;

      if (typeof merchantAddress !== 'string' || !StrKey.isValidEd25519PublicKey(merchantAddress)) {
        sendApiError(res, 400, 'merchantAddress must be a valid Stellar public key (G...)');
        return;
      }

      const session = await store.get(orderId ?? '');
      if (!session) {
        sendApiError(res, 404, 'Escrow session not found');
        return;
      }
      if (session.status !== 'deposited') {
        sendApiError(res, 409, `Session is ${session.status}, not deposited. Release is only valid after a confirmed deposit.`);
        return;
      }
      if (merchantAddress !== session.merchantAddress) {
        sendApiError(res, 403, `merchantAddress ${merchantAddress} does not match session merchant ${session.merchantAddress}`);
        return;
      }

      // Optional partial-settlement amount: omitted → full remaining amount.
      const releaseAmount = resolveSettlementAmount(
        (req.body as Record<string, unknown>)['amount'],
        session,
      );
      if (!releaseAmount.ok) {
        sendApiError(res, 400, releaseAmount.error);
        return;
      }

      const { unsignedXdr, networkPassphrase: passphrase } =
        await escrowClient!.buildReleaseXdr(session.orderId, merchantAddress, BigInt(releaseAmount.amount));

      res.json({
        unsignedReleaseXdr: unsignedXdr,
        networkPassphrase: passphrase,
        orderId,
        amount: releaseAmount.amount,
        remainingAmount: session.remainingAmount,
      });
    } catch (err) {
      handleEscrowError(err, res, 'POST /escrow/:orderId/release');
    }
  });

  // ─── POST /api/escrow/:orderId/release/submit ─────────────────────────────

  router.post('/escrow/:orderId/release/submit', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    if (requireReleaseAuth(req, res)) return;
    try {
      const { orderId } = req.params;
      const { signedReleaseXdr } = req.body as Record<string, unknown>;

      if (typeof signedReleaseXdr !== 'string' || !signedReleaseXdr) {
        sendApiError(res, 400, 'signedReleaseXdr is required');
        return;
      }

      const session = await store.get(orderId ?? '');
      if (!session) {
        sendApiError(res, 404, 'Escrow session not found');
        return;
      }
      if (session.status !== 'deposited') {
        sendApiError(res, 409, `Session is ${session.status}, not deposited`);
        return;
      }

      // Optional partial-settlement amount: omitted → full remaining amount.
      // The submitted XDR must carry exactly this amount as its release argument.
      const releaseAmount = resolveSettlementAmount(
        (req.body as Record<string, unknown>)['amount'],
        session,
      );
      if (!releaseAmount.ok) {
        sendApiError(res, 400, releaseAmount.error);
        return;
      }

      if (inFlight.has(orderId + ':release')) {
        sendApiError(res, 409, 'Release submission already in progress');
        return;
      }

      // Parse and validate release XDR
      let tx: import('@stellar/stellar-sdk').Transaction;
      try {
        const parsed = TransactionBuilder.fromXDR(signedReleaseXdr, networkPassphrase);
        if (!('operations' in parsed)) {
          sendApiError(res, 400, 'FeeBump transactions are not accepted');
          return;
        }
        tx = parsed as import('@stellar/stellar-sdk').Transaction;
      } catch {
        sendApiError(res, 400, 'Invalid transaction XDR');
        return;
      }

      const releaseValidationError = validateReleaseArgs(tx, session, BigInt(releaseAmount.amount), networkPassphrase);
      if (releaseValidationError) {
        sendApiError(res, 400, releaseValidationError);
        return;
      }

      inFlight.add(orderId + ':release');
      let txHash: string;
      try {
        const result = await rpcClient.submitSignedTx({ signedXdr: signedReleaseXdr, networkPassphrase });
        txHash = result.txHash;
      } catch (err) {
        inFlight.delete(orderId + ':release');
        throw err;
      }
      inFlight.delete(orderId + ':release');

      // Post-confirmation: read the on-chain record. A partial release keeps
      // the escrow Held with a smaller remaining balance; only a record that
      // reports Released maps to the terminal session status.
      const releaseRecord = await escrowClient!.getEscrow(session.orderId);
      if (releaseRecord.status === 'Held') {
        await store.update(orderId, {
          status: 'deposited',
          remainingAmount: releaseRecord.remaining.toString(),
        });
        res.json({
          txHash,
          status: 'deposited',
          orderId,
          remainingAmount: releaseRecord.remaining.toString(),
        });
        return;
      }
      if (releaseRecord.status !== 'Released') {
        sendApiError(res, 400, `On-chain status is ${releaseRecord.status}, expected Released`, undefined, { txHash });
        return;
      }

      await store.update(orderId, { status: 'fulfilled', remainingAmount: '0' });
      res.json({ txHash, status: 'fulfilled', orderId, remainingAmount: '0' });
    } catch (err) {
      inFlight.delete((req.params.orderId ?? '') + ':release');
      handleEscrowError(err, res, 'POST /escrow/:orderId/release/submit');
    }
  });

  // ─── POST /api/escrow/:orderId/refund ─────────────────────────────────────

  router.post('/escrow/:orderId/refund', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    try {
      const { orderId } = req.params;
      const { callerAddress } = req.body as Record<string, unknown>;

      if (typeof callerAddress !== 'string' || !StrKey.isValidEd25519PublicKey(callerAddress)) {
        sendApiError(res, 400, 'callerAddress must be a valid Stellar public key (G...)');
        return;
      }

      const session = await store.get(orderId ?? '');
      if (!session) {
        sendApiError(res, 404, 'Escrow session not found');
        return;
      }
      if (session.status !== 'deposited') {
        sendApiError(res, 409, `Session is ${session.status}, not deposited`);
        return;
      }
      if (callerAddress !== session.payerAddress && callerAddress !== session.merchantAddress) {
        sendApiError(res, 403, 'callerAddress must be either the payer or merchant for this session');
        return;
      }

      // Optional partial-settlement amount: omitted → full remaining amount.
      const refundAmount = resolveSettlementAmount(
        (req.body as Record<string, unknown>)['amount'],
        session,
      );
      if (!refundAmount.ok) {
        sendApiError(res, 400, refundAmount.error);
        return;
      }

      const { unsignedXdr, networkPassphrase: passphrase } =
        await escrowClient!.buildRefundXdr(session.orderId, callerAddress, BigInt(refundAmount.amount));

      res.json({
        unsignedRefundXdr: unsignedXdr,
        networkPassphrase: passphrase,
        orderId,
        amount: refundAmount.amount,
        remainingAmount: session.remainingAmount,
      });
    } catch (err) {
      handleEscrowError(err, res, 'POST /escrow/:orderId/refund');
    }
  });

  // ─── POST /api/escrow/:orderId/refund/submit ──────────────────────────────

  router.post('/escrow/:orderId/refund/submit', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    try {
      const { orderId } = req.params;
      const { signedRefundXdr, callerAddress } = req.body as Record<string, unknown>;

      if (typeof signedRefundXdr !== 'string' || !signedRefundXdr) {
        sendApiError(res, 400, 'signedRefundXdr is required');
        return;
      }
      if (typeof callerAddress !== 'string' || !StrKey.isValidEd25519PublicKey(callerAddress)) {
        sendApiError(res, 400, 'callerAddress must be a valid Stellar public key (G...)');
        return;
      }

      const session = await store.get(orderId ?? '');
      if (!session) {
        sendApiError(res, 404, 'Escrow session not found');
        return;
      }
      if (session.status !== 'deposited') {
        sendApiError(res, 409, `Session is ${session.status}, not deposited`);
        return;
      }
      if (callerAddress !== session.payerAddress && callerAddress !== session.merchantAddress) {
        sendApiError(res, 403, 'callerAddress must be either the payer or merchant');
        return;
      }

      // Optional partial-settlement amount: omitted → full remaining amount.
      // The submitted XDR must carry exactly this amount as its refund argument.
      const refundAmount = resolveSettlementAmount(
        (req.body as Record<string, unknown>)['amount'],
        session,
      );
      if (!refundAmount.ok) {
        sendApiError(res, 400, refundAmount.error);
        return;
      }

      if (inFlight.has(orderId + ':refund')) {
        sendApiError(res, 409, 'Refund submission already in progress');
        return;
      }

      let tx: import('@stellar/stellar-sdk').Transaction;
      try {
        const parsed = TransactionBuilder.fromXDR(signedRefundXdr, networkPassphrase);
        if (!('operations' in parsed)) {
          sendApiError(res, 400, 'FeeBump transactions are not accepted');
          return;
        }
        tx = parsed as import('@stellar/stellar-sdk').Transaction;
      } catch {
        sendApiError(res, 400, 'Invalid transaction XDR');
        return;
      }

      const refundValidationError = validateRefundArgs(tx, session, callerAddress, BigInt(refundAmount.amount), networkPassphrase);
      if (refundValidationError) {
        sendApiError(res, 400, refundValidationError);
        return;
      }

      inFlight.add(orderId + ':refund');
      let txHash: string;
      try {
        const result = await rpcClient.submitSignedTx({ signedXdr: signedRefundXdr, networkPassphrase });
        txHash = result.txHash;
      } catch (err) {
        inFlight.delete(orderId + ':refund');
        throw err;
      }
      inFlight.delete(orderId + ':refund');

      // Post-confirmation: read the on-chain record. A partial refund keeps
      // the escrow Held with a smaller remaining balance; only a record that
      // reports Refunded maps to the terminal session status.
      const refundRecord = await escrowClient!.getEscrow(session.orderId);
      if (refundRecord.status === 'Held') {
        await store.update(orderId, {
          status: 'deposited',
          remainingAmount: refundRecord.remaining.toString(),
        });
        res.json({
          txHash,
          status: 'deposited',
          orderId,
          remainingAmount: refundRecord.remaining.toString(),
        });
        return;
      }
      if (refundRecord.status !== 'Refunded') {
        sendApiError(res, 400, `On-chain status is ${refundRecord.status}, expected Refunded`, undefined, { txHash });
        return;
      }

      await store.update(orderId, { status: 'refunded', remainingAmount: '0' });
      res.json({ txHash, status: 'refunded', orderId, remainingAmount: '0' });
    } catch (err) {
      inFlight.delete((req.params.orderId ?? '') + ':refund');
      handleEscrowError(err, res, 'POST /escrow/:orderId/refund/submit');
    }
  });

  // ─── POST /api/escrow/:orderId/extend ─────────────────────────────────────

  router.post('/escrow/:orderId/extend', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    try {
      const { orderId } = req.params;
      const { callerAddress } = req.body as Record<string, unknown>;

      if (typeof callerAddress !== 'string' || !StrKey.isValidEd25519PublicKey(callerAddress)) {
        sendApiError(res, 400, 'callerAddress must be a valid Stellar public key (G...)');
        return;
      }

      const session = await store.get(orderId ?? '');
      if (!session) {
        sendApiError(res, 404, 'Escrow session not found');
        return;
      }
      if (session.status !== 'deposited') {
        sendApiError(res, 409, `Session is ${session.status}, not deposited`);
        return;
      }
      if (callerAddress !== session.payerAddress && callerAddress !== session.merchantAddress) {
        sendApiError(res, 403, 'callerAddress must be either the payer or merchant for this session');
        return;
      }

      const { unsignedXdr, networkPassphrase: passphrase } =
        await escrowClient!.buildExtendXdr(session.orderId, callerAddress);

      res.json({ unsignedExtendXdr: unsignedXdr, networkPassphrase: passphrase, orderId });
    } catch (err) {
      handleEscrowError(err, res, 'POST /escrow/:orderId/extend');
    }
  });

  // ─── POST /api/escrow/:orderId/extend/submit ──────────────────────────────

  router.post('/escrow/:orderId/extend/submit', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    try {
      const { orderId } = req.params;
      const { signedExtendXdr, callerAddress } = req.body as Record<string, unknown>;

      if (typeof signedExtendXdr !== 'string' || !signedExtendXdr) {
        sendApiError(res, 400, 'signedExtendXdr is required');
        return;
      }
      if (typeof callerAddress !== 'string' || !StrKey.isValidEd25519PublicKey(callerAddress)) {
        sendApiError(res, 400, 'callerAddress must be a valid Stellar public key (G...)');
        return;
      }

      const session = await store.get(orderId ?? '');
      if (!session) {
        sendApiError(res, 404, 'Escrow session not found');
        return;
      }
      if (session.status !== 'deposited') {
        sendApiError(res, 409, `Session is ${session.status}, not deposited`);
        return;
      }
      if (callerAddress !== session.payerAddress && callerAddress !== session.merchantAddress) {
        sendApiError(res, 403, 'callerAddress must be either the payer or merchant');
        return;
      }

      if (inFlight.has(orderId + ':extend')) {
        sendApiError(res, 409, 'Extend submission already in progress');
        return;
      }

      let tx: import('@stellar/stellar-sdk').Transaction;
      try {
        const parsed = TransactionBuilder.fromXDR(signedExtendXdr, networkPassphrase);
        if (!('operations' in parsed)) {
          sendApiError(res, 400, 'FeeBump transactions are not accepted');
          return;
        }
        tx = parsed as import('@stellar/stellar-sdk').Transaction;
      } catch {
        sendApiError(res, 400, 'Invalid transaction XDR');
        return;
      }

      const extendValidationError = validateExtendArgs(tx, session, callerAddress);
      if (extendValidationError) {
        sendApiError(res, 400, extendValidationError);
        return;
      }

      inFlight.add(orderId + ':extend');
      let txHash: string;
      try {
        const result = await rpcClient.submitSignedTx({ signedXdr: signedExtendXdr, networkPassphrase });
        txHash = result.txHash;
      } catch (err) {
        inFlight.delete(orderId + ':extend');
        throw err;
      }
      inFlight.delete(orderId + ':extend');

      // Post-confirmation: the escrow entry must still exist and be Held.
      // extend_escrow_ttl only bumps the persistent-storage TTL — it must not
      // change the escrow status, so the session stays 'deposited'.
      const extendRecord = await escrowClient!.getEscrow(session.orderId);
      if (extendRecord.status !== 'Held') {
        sendApiError(res, 400, `On-chain status is ${extendRecord.status}, expected Held after TTL extension`, undefined, { txHash });
        return;
      }

      res.json({ txHash, status: 'deposited', orderId });
    } catch (err) {
      inFlight.delete((req.params.orderId ?? '') + ':extend');
      handleEscrowError(err, res, 'POST /escrow/:orderId/extend/submit');
    }
  });

  // ─── GET /api/escrow/:orderId ─────────────────────────────────────────────

  router.get('/escrow/:orderId', async (req: Request, res: Response) => {
    if (notConfigured(res)) return;
    try {
      const { orderId } = req.params;

      const session = await store.get(orderId ?? '');
      if (!session) {
        res.status(404).json({ error: 'Escrow session not found' });
        return;
      }

      let onChainRecord: unknown = null;
      let reconcileError: string | null = null;

      try {
        const record = await escrowClient!.getEscrow(session.orderId);
        onChainRecord = {
          payer: record.payer,
          merchant: record.merchant,
          amount: record.amount.toString(),
          remaining: record.remaining.toString(),
          token: record.token,
          status: record.status,
          deposited_at: record.deposited_at,
          timeout_ledgers: record.timeout_ledgers,
        };

        // Only reconcile status if payer/merchant/amount/token match the session.
        // If they don't match, do NOT promote the session and report the discrepancy.
        const mismatch = verifyOnChainRecord(record, session);
        if (mismatch) {
          reconcileError = `On-chain record does not match session: ${mismatch}`;
          // Do not update status — return discrepancy for investigation
        } else {
          const onChainStatus = escrowRecordToSessionStatus(record);
          const current = await store.get(orderId ?? '');
          if (!current) {
            res.status(404).json({ error: 'Escrow session not found' });
            return;
          }
          // Only update if not already in a terminal mismatch/failed state
          if (current.status !== 'mismatch' && current.status !== 'failed') {
            if (onChainStatus !== current.status) {
              await store.update(orderId ?? '', { status: onChainStatus });
            }
          }
        }
      } catch (rpcErr) {
        if (rpcErr instanceof EscrowClientError && rpcErr.code === 2) {
          // NotFound = not yet deposited on-chain, normal for pending sessions
          onChainRecord = null;
        } else {
          console.warn('[escrow] GET on-chain read failed:', rpcErr);
        }
      }

      const latestSession = await store.get(orderId ?? '');
      if (!latestSession) {
        res.status(404).json({ error: 'Escrow session not found' });
        return;
      }
      res.json({
        orderId,
        status: latestSession.status,
        ...(latestSession.payerUnlockLedger !== undefined && { payerUnlockLedger: latestSession.payerUnlockLedger }),
        onChain: onChainRecord,
        reconcileError,
        session: {
          sessionId: latestSession.sessionId,
          payerAddress: latestSession.payerAddress,
          merchantAddress: latestSession.merchantAddress,
          tokenContractId: latestSession.tokenContractId,
          amount: latestSession.amount,
          remainingAmount: latestSession.remainingAmount,
          network: latestSession.network,
          contractId: latestSession.contractId,
          createdAt: latestSession.createdAt,
        },
      });
    } catch (err) {
      handleEscrowError(err, res, 'GET /escrow/:orderId');
    }
  });

  return router;
}

// ─── XDR validation helpers ───────────────────────────────────────────────────

/**
 * Extract the invokeContract call from an invokeHostFunction operation.
 * Returns an error string if the operation is not a valid invokeContract call.
 *
 * @stellar/stellar-sdk@17 changed the operation object model: `func` is now a
 * plain object with a `type` string property and an `invokeContract` property
 * (not a method). `contractAddress`, `functionName`, and `args` are also plain
 * properties, not methods. This function adapts to that new shape.
 */
function extractInvokeContract(op: { type: string }): {
  ic: { functionName: { toString(): string }; args: unknown[] };
  contractAddress: string;
} | { error: string } {
  if (op.type !== 'invokeHostFunction') {
    return { error: `Expected invokeHostFunction operation, got ${op.type}` };
  }

  const opAny = op as {
    func?: {
      type?: string;
      invokeContract?: {
        contractAddress?: {
          contractId?: { value: Uint8Array };
        };
        functionName?: { toString(): string };
        args?: unknown[];
      };
    };
  };

  const funcType = opAny.func?.type;
  if (funcType !== 'hostFunctionTypeInvokeContract') {
    return { error: `HostFunction type must be invokeContract, got ${funcType ?? 'unknown'}` };
  }

  const ic = opAny.func?.invokeContract;
  if (!ic) {
    return { error: 'Cannot access invokeContract from operation' };
  }

  let contractAddress: string;
  try {
    const contractIdBytes = ic.contractAddress?.contractId?.value;
    if (!contractIdBytes) {
      return { error: 'Cannot read contract address bytes from operation' };
    }
    contractAddress = StrKey.encodeContract(contractIdBytes);
  } catch (e) {
    return { error: `Cannot decode contract address: ${String(e)}` };
  }

  const functionName = ic.functionName;
  const args = ic.args ?? [];

  if (!functionName) {
    return { error: 'Cannot read function name from operation' };
  }

  return { ic: { functionName, args }, contractAddress };
}

/**
 * Validate a signed deposit transaction's arguments against the session.
 *
 * Checks (in order):
 *  1. Exactly one operation
 *  2. invokeHostFunction with invokeContract host function type
 *  3. No per-operation source account OR it matches payerAddress
 *  4. Transaction source == payerAddress
 *  5. Contract ID == session.contractId
 *  6. Method == "deposit"
 *  7. arg[0] payer    == session.payerAddress
 *  8. arg[1] merchant == session.merchantAddress
 *  9. arg[2] amount   == BigInt(session.amount)  (exact)
 * 10. arg[3] token    == session.tokenContractId
 * 11. arg[4] order_id == session.orderId bytes   (exact 32-byte comparison)
 * 12. arg[5] timeout  == session.requestedTimeoutLedgers (exact)
 */
function validateDepositArgs(
  tx: import('@stellar/stellar-sdk').Transaction,
  session: EscrowCheckoutSession,
  _networkPassphrase: string,
): string | null {
  if (tx.operations.length !== 1) {
    return `Expected exactly 1 operation, got ${tx.operations.length}`;
  }

  const op = tx.operations[0]!;

  // Check per-operation source if present
  if ('source' in op && op.source && op.source !== session.payerAddress) {
    return `Operation source ${String(op.source)} does not match payer ${session.payerAddress}`;
  }

  // Transaction-level source must be payer
  if (tx.source !== session.payerAddress) {
    return `Transaction source ${tx.source} does not match payer ${session.payerAddress}`;
  }

  const extracted = extractInvokeContract(op);
  if ('error' in extracted) return extracted.error;
  const { ic, contractAddress } = extracted;

  if (contractAddress !== session.contractId) {
    return `Contract address mismatch: expected ${session.contractId}, got ${contractAddress}`;
  }

  const methodName = ic.functionName.toString();
  if (methodName !== 'deposit') {
    return `Expected method "deposit", got "${methodName}"`;
  }

  // Decode and validate each argument positionally
  const rawArgs = ic.args;
  if (rawArgs.length !== 6) {
    return `Expected 6 deposit arguments, got ${rawArgs.length}`;
  }

  // arg[0]: payer (Address → string)
  const argPayer = decodeScVal(rawArgs[0]);
  if (typeof argPayer !== 'string' || argPayer !== session.payerAddress) {
    return `arg[0] payer mismatch: expected ${session.payerAddress}, got ${String(argPayer)}`;
  }

  // arg[1]: merchant (Address → string)
  const argMerchant = decodeScVal(rawArgs[1]);
  if (typeof argMerchant !== 'string' || argMerchant !== session.merchantAddress) {
    return `arg[1] merchant mismatch: expected ${session.merchantAddress}, got ${String(argMerchant)}`;
  }

  // arg[2]: amount (i128 → bigint)
  const argAmount = decodeScVal(rawArgs[2]);
  if (typeof argAmount !== 'bigint' || argAmount !== BigInt(session.amount)) {
    return `arg[2] amount mismatch: expected ${session.amount}, got ${String(argAmount)}`;
  }

  // arg[3]: token (Address → string)
  const argToken = decodeScVal(rawArgs[3]);
  if (typeof argToken !== 'string' || argToken !== session.tokenContractId) {
    return `arg[3] token mismatch: expected ${session.tokenContractId}, got ${String(argToken)}`;
  }

  // arg[4]: order_id (bytes → Buffer-like)
  const argOrderId = decodeScVal(rawArgs[4]);
  const expectedBytes = Buffer.from(session.orderId, 'hex');
  let actualBytes: Buffer;
  if (Buffer.isBuffer(argOrderId)) {
    actualBytes = argOrderId;
  } else if (argOrderId instanceof Uint8Array) {
    actualBytes = Buffer.from(argOrderId);
  } else if (argOrderId && typeof argOrderId === 'object' && 'data' in argOrderId) {
    actualBytes = Buffer.from((argOrderId as { data: number[] }).data);
  } else {
    return `arg[4] order_id has unexpected type: ${typeof argOrderId}`;
  }
  if (!actualBytes.equals(expectedBytes)) {
    return `arg[4] order_id mismatch: expected ${session.orderId}, got ${actualBytes.toString('hex')}`;
  }

  // arg[5]: timeout_ledgers (u32 → number)
  const argTimeout = decodeScVal(rawArgs[5]);
  if (typeof argTimeout !== 'number' || argTimeout !== session.requestedTimeoutLedgers) {
    return `arg[5] timeout_ledgers mismatch: expected ${session.requestedTimeoutLedgers}, got ${String(argTimeout)}`;
  }

  return null;
}

/**
 * Validate a signed release transaction.
 * method == "release", arg[0] == session.orderId,
 * arg[1] (amount) == the requested settlement amount (exact bigint) and must
 * not exceed the session's remaining amount, tx.source == session.merchantAddress
 */
function validateReleaseArgs(
  tx: import('@stellar/stellar-sdk').Transaction,
  session: EscrowCheckoutSession,
  amount: bigint,
  _networkPassphrase: string,
): string | null {
  if (tx.operations.length !== 1) {
    return `Expected exactly 1 operation, got ${tx.operations.length}`;
  }

  const op = tx.operations[0]!;

  if (tx.source !== session.merchantAddress) {
    return `Transaction source ${tx.source} does not match merchant ${session.merchantAddress}`;
  }

  const extracted = extractInvokeContract(op);
  if ('error' in extracted) return extracted.error;
  const { ic, contractAddress } = extracted;

  if (contractAddress !== session.contractId) {
    return `Contract address mismatch: expected ${session.contractId}, got ${contractAddress}`;
  }

  const methodName = ic.functionName.toString();
  if (methodName !== 'release') {
    return `Expected method "release", got "${methodName}"`;
  }

  const rawArgs = ic.args;
  if (rawArgs.length !== 2) {
    return `Expected 2 release arguments (order_id, amount), got ${rawArgs.length}`;
  }

  const argOrderId = decodeScVal(rawArgs[0]);
  const expectedBytes = Buffer.from(session.orderId, 'hex');
  let actualBytes: Buffer;
  if (Buffer.isBuffer(argOrderId)) {
    actualBytes = argOrderId;
  } else if (argOrderId instanceof Uint8Array) {
    actualBytes = Buffer.from(argOrderId);
  } else if (argOrderId && typeof argOrderId === 'object' && 'data' in argOrderId) {
    actualBytes = Buffer.from((argOrderId as { data: number[] }).data);
  } else {
    return `arg[0] order_id has unexpected type`;
  }
  if (!actualBytes.equals(expectedBytes)) {
    return `arg[0] order_id mismatch: expected ${session.orderId}, got ${actualBytes.toString('hex')}`;
  }

  // arg[1]: amount (i128 → bigint) — must equal the requested settlement
  // amount exactly and never exceed the session's remaining amount.
  const argAmount = decodeScVal(rawArgs[1]);
  if (typeof argAmount !== 'bigint' || argAmount !== amount) {
    return `arg[1] amount mismatch: expected ${amount}, got ${String(argAmount)}`;
  }
  if (argAmount > BigInt(session.remainingAmount)) {
    return `arg[1] amount ${argAmount} exceeds the session's remaining amount ${session.remainingAmount}`;
  }

  return null;
}

/**
 * Validate a signed refund transaction.
 * method == "refund", arg[0] == session.orderId, arg[1] == callerAddress,
 * arg[2] (amount) == the requested settlement amount (exact bigint) and must
 * not exceed the session's remaining amount, tx.source == callerAddress
 */
function validateRefundArgs(
  tx: import('@stellar/stellar-sdk').Transaction,
  session: EscrowCheckoutSession,
  callerAddress: string,
  amount: bigint,
  _networkPassphrase: string,
): string | null {
  if (tx.operations.length !== 1) {
    return `Expected exactly 1 operation, got ${tx.operations.length}`;
  }

  const op = tx.operations[0]!;

  if (tx.source !== callerAddress) {
    return `Transaction source ${tx.source} does not match callerAddress ${callerAddress}`;
  }

  const extracted = extractInvokeContract(op);
  if ('error' in extracted) return extracted.error;
  const { ic, contractAddress } = extracted;

  if (contractAddress !== session.contractId) {
    return `Contract address mismatch: expected ${session.contractId}, got ${contractAddress}`;
  }

  const methodName = ic.functionName.toString();
  if (methodName !== 'refund') {
    return `Expected method "refund", got "${methodName}"`;
  }

  const rawArgs = ic.args;
  if (rawArgs.length !== 3) {
    return `Expected 3 refund arguments (order_id, caller, amount), got ${rawArgs.length}`;
  }

  const argOrderId = decodeScVal(rawArgs[0]);
  const expectedBytes = Buffer.from(session.orderId, 'hex');
  let actualBytes: Buffer;
  if (Buffer.isBuffer(argOrderId)) {
    actualBytes = argOrderId;
  } else if (argOrderId instanceof Uint8Array) {
    actualBytes = Buffer.from(argOrderId);
  } else if (argOrderId && typeof argOrderId === 'object' && 'data' in argOrderId) {
    actualBytes = Buffer.from((argOrderId as { data: number[] }).data);
  } else {
    return `arg[0] order_id has unexpected type`;
  }
  if (!actualBytes.equals(expectedBytes)) {
    return `arg[0] order_id mismatch: expected ${session.orderId}, got ${actualBytes.toString('hex')}`;
  }

  const argCaller = decodeScVal(rawArgs[1]);
  if (typeof argCaller !== 'string' || argCaller !== callerAddress) {
    return `arg[1] caller mismatch: expected ${callerAddress}, got ${String(argCaller)}`;
  }

  // arg[2]: amount (i128 → bigint) — must equal the requested settlement
  // amount exactly and never exceed the session's remaining amount.
  const argAmount = decodeScVal(rawArgs[2]);
  if (typeof argAmount !== 'bigint' || argAmount !== amount) {
    return `arg[2] amount mismatch: expected ${amount}, got ${String(argAmount)}`;
  }
  if (argAmount > BigInt(session.remainingAmount)) {
    return `arg[2] amount ${argAmount} exceeds the session's remaining amount ${session.remainingAmount}`;
  }

  return null;
}

/**
 * Validate a signed extend_escrow_ttl transaction.
 * method == "extend_escrow_ttl", arg[0] == session.orderId (single argument),
 * tx.source == callerAddress (payer or merchant).
 */
function validateExtendArgs(
  tx: import('@stellar/stellar-sdk').Transaction,
  session: EscrowCheckoutSession,
  callerAddress: string,
): string | null {
  if (tx.operations.length !== 1) {
    return `Expected exactly 1 operation, got ${tx.operations.length}`;
  }

  const op = tx.operations[0]!;

  if (tx.source !== callerAddress) {
    return `Transaction source ${tx.source} does not match callerAddress ${callerAddress}`;
  }

  const extracted = extractInvokeContract(op);
  if ('error' in extracted) return extracted.error;
  const { ic, contractAddress } = extracted;

  if (contractAddress !== session.contractId) {
    return `Contract address mismatch: expected ${session.contractId}, got ${contractAddress}`;
  }

  const methodName = ic.functionName.toString();
  if (methodName !== 'extend_escrow_ttl') {
    return `Expected method "extend_escrow_ttl", got "${methodName}"`;
  }

  const rawArgs = ic.args;
  if (rawArgs.length !== 1) {
    return `Expected 1 extend_escrow_ttl argument, got ${rawArgs.length}`;
  }

  const argOrderId = decodeScVal(rawArgs[0]);
  const expectedBytes = Buffer.from(session.orderId, 'hex');
  let actualBytes: Buffer;
  if (Buffer.isBuffer(argOrderId)) {
    actualBytes = argOrderId;
  } else if (argOrderId instanceof Uint8Array) {
    actualBytes = Buffer.from(argOrderId);
  } else if (argOrderId && typeof argOrderId === 'object' && 'data' in argOrderId) {
    actualBytes = Buffer.from((argOrderId as { data: number[] }).data);
  } else {
    return `arg[0] order_id has unexpected type`;
  }
  if (!actualBytes.equals(expectedBytes)) {
    return `arg[0] order_id mismatch: expected ${session.orderId}, got ${actualBytes.toString('hex')}`;
  }

  return null;
}

/** Decode a raw ScVal to a native JS value using scValToNative. */
function decodeScVal(raw: unknown): unknown {
  try {
    return scValToNative(raw as Parameters<typeof scValToNative>[0]);
  } catch {
    return undefined;
  }
}

/**
 * Verify that an on-chain EscrowRecord matches the session's stored values.
 * Returns a mismatch description string, or null if everything matches.
 */
function verifyOnChainRecord(
  record: { payer: string; merchant: string; amount: bigint; token: string; status: string },
  session: EscrowCheckoutSession,
): string | null {
  if (record.payer !== session.payerAddress) {
    return `payer: on-chain ${record.payer} != session ${session.payerAddress}`;
  }
  if (record.merchant !== session.merchantAddress) {
    return `merchant: on-chain ${record.merchant} != session ${session.merchantAddress}`;
  }
  if (record.amount !== BigInt(session.amount)) {
    return `amount: on-chain ${record.amount} != session ${session.amount}`;
  }
  if (record.token !== session.tokenContractId) {
    return `token: on-chain ${record.token} != session ${session.tokenContractId}`;
  }
  return null;
}

// ─── Factory for demo/server.ts usage ────────────────────────────────────────

/**
 * Build the escrow router from environment variables.
 *
 * `opts.releaseApiKey` overrides RELEASE_API_KEY when provided. The session
 * store is injectable so callers that own database lifecycles (the demo app,
 * which closes SQLite handles on shutdown) can pass a persistent
 * SqliteEscrowSessionStore; when omitted a fresh in-memory store is used.
 */
export function createEscrowRouterFromEnv(
  network: StellarNetwork,
  opts: { releaseApiKey?: string; sessionStore?: EscrowSessionStore } = {},
): Router {
  const contractId = process.env['ESCROW_CONTRACT_ID'];
  const rpcUrl = process.env['SOROBAN_RPC_URL'] ?? SOROBAN_RPC_URLS[network];
  const isProd = process.env['NODE_ENV'] === 'production';

  // Resolve the release key: the explicit option takes priority, then RELEASE_API_KEY env var.
  const resolvedReleaseApiKey = opts.releaseApiKey ?? process.env['RELEASE_API_KEY'];

  if (!contractId) {
    console.warn('[escrow] ESCROW_CONTRACT_ID is not set. Escrow routes will return 503.');
  }

  if (isProd && !resolvedReleaseApiKey) {
    console.warn(
      '[escrow] WARNING: RELEASE_API_KEY is not set in production. ' +
      'Release and refund endpoints will return 503 until it is configured. ' +
      'Set the RELEASE_API_KEY environment variable.',
    );
  }

  // Parse and validate ESCROW_DEFAULT_TIMEOUT_LEDGERS.
  // Valid range: integer in [1, 6307200]. Unset → 0 (use contract default).
  let defaultTimeoutLedgers: number | undefined;
  const rawTimeout = process.env['ESCROW_DEFAULT_TIMEOUT_LEDGERS'];
  if (rawTimeout !== undefined) {
    const parsed = Number(rawTimeout);
    if (!Number.isInteger(parsed) || parsed < MIN_TIMEOUT_LEDGERS || parsed > MAX_TIMEOUT_LEDGERS) {
      console.error(
        `[escrow] ESCROW_DEFAULT_TIMEOUT_LEDGERS="${rawTimeout}" is invalid. ` +
        `Must be an integer in [${MIN_TIMEOUT_LEDGERS}, ${MAX_TIMEOUT_LEDGERS}]. Exiting.`,
      );
      process.exit(1);
    }
    defaultTimeoutLedgers = parsed;
  }

  const parseAllowList = (
    raw: string | undefined,
    envName: string,
    kind: 'account' | 'contract',
  ): string[] | undefined => {
    if (raw === undefined) return undefined;
    const values = raw.split(',').map((v) => v.trim()).filter((v) => v.length > 0);
    if (values.length === 0) {
      console.error(`[escrow] ${envName} is set but contains no valid entries. Exiting.`);
      process.exit(1);
    }
    for (const value of values) {
      const valid = kind === 'account' ? StrKey.isValidEd25519PublicKey(value) : StrKey.isValidContract(value);
      if (!valid) {
        const expected = kind === 'account' ? 'Stellar public key (G...)' : 'Stellar contract address (C...)';
        console.error(`[escrow] ${envName} contains an invalid ${expected}: "${value}". Exiting.`);
        process.exit(1);
      }
    }
    return values;
  };

  const allowedMerchantAddresses = parseAllowList(
    process.env['ESCROW_ALLOWED_MERCHANTS'],
    'ESCROW_ALLOWED_MERCHANTS',
    'account',
  );
  const allowedTokenContractIds = parseAllowList(
    process.env['ESCROW_ALLOWED_TOKENS'],
    'ESCROW_ALLOWED_TOKENS',
    'contract',
  );

  if (network === 'mainnet') {
    if (!allowedMerchantAddresses) {
      console.warn('[escrow] WARNING: ESCROW_ALLOWED_MERCHANTS is not set on mainnet. Any merchant address will be accepted.');
    }
    if (!allowedTokenContractIds) {
      console.warn('[escrow] WARNING: ESCROW_ALLOWED_TOKENS is not set on mainnet. Any token contract will be accepted.');
    }
  }

  return createEscrowRouter({
    contractId,
    network,
    releaseApiKey: resolvedReleaseApiKey,
    rpcClient: contractId ? new HttpSorobanRpcClient(rpcUrl, network) : undefined,
    sessionStore: opts.sessionStore,
    ...(defaultTimeoutLedgers !== undefined ? { defaultTimeoutLedgers } : {}),
    ...(allowedMerchantAddresses ? { allowedMerchantAddresses } : {}),
    ...(allowedTokenContractIds ? { allowedTokenContractIds } : {}),
  });
}

// The store contract (EscrowSessionStore) is exported inline above; the
// in-memory implementation class is declared `export class`, so no duplicate
// re-export list is needed here.
