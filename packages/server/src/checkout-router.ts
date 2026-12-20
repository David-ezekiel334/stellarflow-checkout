/**
 * checkout-router.ts
 *
 * Express router exposing the StellarFlow Checkout API.
 *
 * Endpoints:
 *   POST /api/checkout                  Create a checkout session + SEP-0007 URI + QR
 *   GET  /api/checkout/:orderId          Poll session status
 *   POST /api/checkout/:orderId/tx       Build unsigned payment tx for in-browser signing
 *   POST /api/checkout/:orderId/submit   Submit a signed tx XDR to Horizon
 *   GET  /api/sessions                   List all sessions (demo/merchant dashboard)
 *
 * Security notes:
 *   - All responses set Content-Type: application/json
 *   - orderId is parsed as BigInt to prevent integer overflow on 64-bit IDs
 *   - Input validation is explicit — no silent coercions
 *   - The /tx endpoint never receives or stores private keys — it only builds
 *     an unsigned transaction envelope. Signing happens entirely in the browser.
 */

import { Router, type Request, type Response } from 'express';
import {
  Horizon as StellarHorizon,
  TransactionBuilder,
  Operation,
  Asset as StellarAsset,
  Memo,
  StrKey,
} from '@stellar/stellar-sdk';
import {
  sessionToSep0007Uri,
  renderQr,
  QuoteService,
  type Asset,
  type StellarNetwork,
  type PaymentStatus,
  USDC_ISSUERS,
  HORIZON_URLS,
  NETWORK_PASSPHRASES,
  toStroops,
} from '@stellarflow/core';
import type { SessionManager } from './session-manager';
import { timingSafeEqualStrings } from './auth';
import { buildPaymentTx } from './tx-builder';
import { mapHorizonSubmitError } from './horizon-error';

// ─── Shared error helper ───────────────────────────────────────────────────────

/**
 * Send a uniform API error envelope.
 *
 * Shape: { error: string, code?: string, detail?: object }
 *
 * `code` carries a machine-readable category (e.g. a contract error name or
 * RPC error kind). `detail` carries structured extras (e.g. { txHash, status })
 * previously returned as top-level keys. HTTP status codes are unchanged.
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

export interface CheckoutRouterOptions {
  sessionManager: SessionManager;
  quoteService: QuoteService;
  merchantAddress: string;
  network: StellarNetwork;
  originDomain?: string;
  /**
   * When set, the GET /api/sessions endpoint requires
   * `Authorization: Bearer <sessionsApiKey>` on every request.
   * If omitted the endpoint remains open (acceptable for local demo use).
   */
  sessionsApiKey?: string;
}

export function createCheckoutRouter(opts: CheckoutRouterOptions): Router {
  const router = Router();
  const { sessionManager, quoteService, merchantAddress, network, originDomain, sessionsApiKey } = opts;

  // Horizon server instance — shared for tx submission
  const horizonServer = new StellarHorizon.Server(HORIZON_URLS[network]);

  // ─── Helper: parse orderId param ───────────────────────────────────────────

  function parseOrderId(raw: string): bigint | null {
    try {
      return BigInt(raw);
    } catch {
      return null;
    }
  }

  // ─── POST /api/checkout ────────────────────────────────────────────────────

  /**
   * Create a checkout session.
   * Body: { fiatAmount: number, assetCode: 'XLM' | 'USDC', label?: string }
   * Returns: session details + SEP-0007 URI + QR code data URLs.
   */
  router.post('/checkout', async (req: Request, res: Response) => {
    try {
      const { fiatAmount, assetCode, label } = req.body as {
        fiatAmount?: unknown;
        assetCode?: unknown;
        label?: unknown;
      };

      if (typeof fiatAmount !== 'number' || !isFinite(fiatAmount) || fiatAmount <= 0) {
        sendApiError(res, 400, 'fiatAmount must be a positive number');
        return;
      }
      if (assetCode !== 'XLM' && assetCode !== 'USDC') {
        sendApiError(res, 400, "assetCode must be 'XLM' or 'USDC'");
        return;
      }

      const quote = await quoteService.quote(fiatAmount, assetCode);
      const asset: Asset =
        assetCode === 'USDC'
          ? { code: 'USDC', issuer: USDC_ISSUERS[network] }
          : { code: 'XLM' };

      const session = await sessionManager.createSession({
        asset,
        amount: quote.cryptoAmount,
        destination: merchantAddress,
        expiresAt: quote.expiresAtMs,
        network,
        label: typeof label === 'string' ? label : undefined,
      });

      const sep0007Uri = sessionToSep0007Uri(session, { originDomain });
      const qr = await renderQr(sep0007Uri);

      res.status(201).json({
        orderId: session.orderId.toString(),
        status: session.status,
        // Capability handed to the caller exactly once: presenting it as the
        // X-StellarFlow-Session-Token header on the status endpoint unlocks the
        // full session payload. OrderIds are small sequential MEMO_ID integers,
        // so the payload itself cannot be gated by the orderId.
        sessionToken: session.sessionToken,
        quote: {
          cryptoAmount: quote.cryptoAmount,
          assetCode: quote.assetCode,
          pricePerUnit: quote.pricePerUnit,
          fiatAmount: quote.fiatAmount,
          expiresAt: quote.expiresAt,
          source: quote.source,
        },
        payment: {
          destination: merchantAddress,
          sep0007Uri,
          qrDataUrl: qr.dataUrl,
          qrSvg: qr.svg,
        },
      });
    } catch (err) {
      console.error('[checkout] POST /checkout error:', err);
      sendApiError(res, 500, 'Internal server error');
    }
  });

  // ─── GET /api/checkout/:orderId ────────────────────────────────────────────

  router.get('/checkout/:orderId', async (req: Request, res: Response) => {
    try {
      const orderIdBig = parseOrderId(req.params.orderId);
      if (orderIdBig === null) {
        sendApiError(res, 400, 'Invalid orderId');
        return;
      }

      let session = await sessionManager.getSession(orderIdBig);
      if (!session) {
        sendApiError(res, 404, 'Session not found');
        return;
      }

      // NOTE: status may change as a side effect of this GET call.
      // Transition both pending and submitting sessions to expired once their
      // quote window has closed, so clients get a definitive terminal state.
      // markExpired uses transitionStatus internally, guarding against overwriting
      // a newer terminal status (e.g. 'paid') set by the Horizon listener between
      // the get() call above and here. It fires quote.expired exactly once even
      // when the sweep races with this GET call.
      if (
        (session.status === 'pending' || session.status === 'submitting') &&
        Date.now() > session.expiresAt
      ) {
        await sessionManager.markExpired(orderIdBig);
        session = { ...session, status: 'expired' };
      }

      // Session-token gate: orderIds are small sequential MEMO_ID integers, so
      // an unauthenticated caller can enumerate /api/checkout/1, /2, ... and
      // would otherwise read every order's label, asset, and amount. Only a
      // request carrying the per-session token (handed out once in the POST
      // /api/checkout response) receives the full payload; a tokenless or
      // wrong-token poll still gets orderId/status/expiresAt with HTTP 200 so
      // simple polling clients keep working and enumeration learns nothing
      // beyond status transitions of guessable ids. The widget is unaffected —
      // it renders label and amounts from the creation response, not from here.
      const tokenHeader = req.headers['x-stellarflow-session-token'];
      const authorized =
        typeof tokenHeader === 'string' &&
        !!session.sessionToken &&
        timingSafeEqualStrings(session.sessionToken, tokenHeader);

      res.json(
        authorized
          ? {
              orderId: session.orderId.toString(),
              status: session.status,
              label: session.label,
              expiresAt: new Date(session.expiresAt).toISOString(),
              asset: session.asset,
              amount: session.amount,
            }
          : {
              orderId: session.orderId.toString(),
              status: session.status,
              expiresAt: new Date(session.expiresAt).toISOString(),
            },
      );
    } catch (err) {
      console.error('[checkout] GET /checkout/:orderId error:', err);
      sendApiError(res, 500, 'Internal server error');
    }
  });

  // ─── POST /api/checkout/:orderId/tx ───────────────────────────────────────

  /**
   * Build an unsigned Stellar payment transaction for in-browser wallet signing.
   *
   * Body: { customerAddress: string }
   *
   * Returns: { txXdr, networkPassphrase }
   *
   * The widget passes txXdr to StellarWalletsKit.signTransaction(), then submits
   * the signed XDR back via POST /api/checkout/:orderId/submit.
   *
   * This endpoint NEVER receives a private key. It only builds and returns an
   * unsigned transaction envelope — the non-custodial invariant is preserved.
   */
  router.post('/checkout/:orderId/tx', async (req: Request, res: Response) => {
    try {
      const orderIdBig = parseOrderId(req.params.orderId);
      if (orderIdBig === null) {
        sendApiError(res, 400, 'Invalid orderId');
        return;
      }

      const { customerAddress } = req.body as { customerAddress?: unknown };
      if (typeof customerAddress !== 'string' || !StrKey.isValidEd25519PublicKey(customerAddress)) {
        sendApiError(res, 400, 'customerAddress must be a valid Stellar public key (G...)');
        return;
      }

      const session = await sessionManager.getSession(orderIdBig);
      if (!session) {
        sendApiError(res, 404, 'Session not found');
        return;
      }
      if (session.status !== 'pending') {
        sendApiError(res, 409, `Session is ${session.status}, not pending`);
        return;
      }
      if (Date.now() > session.expiresAt) {
        sendApiError(res, 410, 'Session quote has expired');
        return;
      }

      const result = await buildPaymentTx(session, customerAddress, network);

      res.json(result);
    } catch (err) {
      // Horizon account not found is a common user error — give a clearer message
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('Not Found') || message.includes('404')) {
        sendApiError(res, 400, 'Customer Stellar account not found or not funded');
        return;
      }
      console.error('[checkout] POST /checkout/:orderId/tx error:', err);
      sendApiError(res, 500, 'Internal server error');
    }
  });

  // ─── POST /api/checkout/:orderId/submit ───────────────────────────────────

  /**
   * Validate and submit a signed transaction XDR to Horizon.
   *
   * Body: { signedTxXdr: string }
   *
   * Before forwarding to Horizon the endpoint VALIDATES that the parsed
   * transaction's operations actually match the checkout session:
   *   - Exactly one payment operation
   *   - Destination matches session.destination
   *   - Asset matches session.asset (code + issuer)
   *   - Amount matches session.amount (exact string comparison after normalisation)
   *   - MEMO_ID matches session.orderId
   *
   * Rejection here is a hard 400 — the XDR is discarded, nothing is submitted
   * to the network. This prevents an attacker who crafts a request directly to
   * this endpoint from getting an unrelated transaction forwarded on their behalf.
   *
   * Note: the non-custodial invariant is still intact — the server never signs
   * anything. We only validate that the customer signed what we asked them to sign.
   */
  router.post('/checkout/:orderId/submit', async (req: Request, res: Response) => {
    try {
      const orderIdBig = parseOrderId(req.params.orderId);
      if (orderIdBig === null) {
        sendApiError(res, 400, 'Invalid orderId');
        return;
      }

      const { signedTxXdr } = req.body as { signedTxXdr?: unknown };
      if (typeof signedTxXdr !== 'string' || !signedTxXdr) {
        sendApiError(res, 400, 'signedTxXdr is required');
        return;
      }

      const session = await sessionManager.getSession(orderIdBig);
      if (!session) {
        sendApiError(res, 404, 'Session not found');
        return;
      }
      if (session.status !== 'pending') {
        sendApiError(res, 409, `Session is ${session.status}, not pending`);
        return;
      }
      if (Date.now() > session.expiresAt) {
        sendApiError(res, 410, 'Session quote has expired');
        return;
      }

      // ── Deserialise ────────────────────────────────────────────────────────
      let tx: ReturnType<typeof TransactionBuilder.fromXDR>;
      try {
        tx = TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASES[network]);
      } catch {
        sendApiError(res, 400, 'Invalid transaction XDR');
        return;
      }

      // FeeBump transactions cannot be StellarFlow payment txs
      if (!('memo' in tx)) {
        sendApiError(res, 400, 'FeeBump transactions are not accepted');
        return;
      }

      // ── Validate memo ──────────────────────────────────────────────────────
      const memo = tx.memo;
      const expectedMemoId = session.orderId.toString();
      if (
        !(memo instanceof Memo) ||
        memo.type !== 'id' ||
        memo.value !== expectedMemoId
      ) {
        sendApiError(res, 400, `Transaction memo mismatch: expected MEMO_ID ${expectedMemoId}, got type=${memo?.type} value=${memo?.value}`);
        return;
      }

      // ── Validate operations ────────────────────────────────────────────────
      const ops = tx.operations;
      if (ops.length !== 1) {
        sendApiError(res, 400, `Transaction must have exactly 1 operation, got ${ops.length}`);
        return;
      }

      const op = ops[0];
      if (op.type !== 'payment') {
        sendApiError(res, 400, `Expected payment operation, got ${op.type}`);
        return;
      }

      const paymentOp = op as Operation.Payment;

      // Validate destination
      if (paymentOp.destination !== session.destination) {
        sendApiError(res, 400, `Transaction destination mismatch: expected ${session.destination}`);
        return;
      }

      // Validate asset
      const expectedAsset =
        session.asset.code === 'XLM'
          ? StellarAsset.native()
          : new StellarAsset(session.asset.code, session.asset.issuer);

      if (!paymentOp.asset.equals(expectedAsset)) {
        sendApiError(res, 400, `Transaction asset mismatch: expected ${expectedAsset.getCode()}`);
        return;
      }

      // Validate amount — use toStroops for exact fixed-point comparison
      let sessionStroops: bigint;
      let opStroops: bigint;
      try {
        sessionStroops = toStroops(session.amount);
        opStroops = toStroops(paymentOp.amount);
      } catch {
        sendApiError(res, 400, `Transaction amount mismatch: expected ${session.amount}, got ${paymentOp.amount}`);
        return;
      }
      if (opStroops !== sessionStroops) {
        sendApiError(res, 400, `Transaction amount mismatch: expected ${session.amount}, got ${paymentOp.amount}`);
        return;
      }

      // ── All checks passed — submit ─────────────────────────────────────────
      // Mark as 'submitting' BEFORE calling Horizon. This is the double-submit
      // guard: a second concurrent call to this endpoint will now see status
      // 'submitting' (not 'pending') and be rejected with 409 before it reaches
      // the XDR validation or Horizon. The window between the status check above
      // and this write is the only remaining race — acceptable in Node's
      // single-threaded event loop since no await separates them.
      await sessionManager.updateStatus(orderIdBig, 'submitting');

      let submitResult: Awaited<ReturnType<typeof horizonServer.submitTransaction>>;
      try {
        submitResult = await horizonServer.submitTransaction(tx);
      } catch (horizonErr) {
        // Submission failed — roll back to pending only if the session is still
        // 'submitting'. If the Horizon listener already marked it 'paid' while
        // this call was in flight (e.g. the tx was accepted but the response
        // timed out), transitionStatus returns false and the paid status is kept.
        await sessionManager.transitionStatus(orderIdBig, ['submitting'], 'pending');
        throw horizonErr;
      }

      res.json({
        hash: submitResult.hash ?? '',
        ledger: (submitResult as { ledger?: number }).ledger ?? null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const mapped = mapHorizonSubmitError(err);
      if (mapped) {
        sendApiError(
          res,
          mapped.status,
          mapped.message,
          mapped.code,
          mapped.resultCodes ? { resultCodes: mapped.resultCodes } : undefined,
        );
        return;
      }
      if (message.includes('transaction') || message.includes('horizon')) {
        sendApiError(res, 400, `Transaction submission failed: ${message}`);
        return;
      }
      console.error('[checkout] POST /checkout/:orderId/submit error:', err);
      sendApiError(res, 500, 'Internal server error');
    }
  });

  // ─── GET /api/sessions ────────────────────────────────────────────────────

  router.get('/sessions', async (_req: Request, res: Response) => {
    // If a sessionsApiKey is configured, require Bearer token auth.
    if (sessionsApiKey) {
      const auth = _req.headers['authorization'];
      const provided = auth?.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!auth || !timingSafeEqualStrings(sessionsApiKey, provided)) {
        sendApiError(res, 401, 'Unauthorized');
        return;
      }
    }
    try {
      // ── Query parameter parsing ────────────────────────────────────────────
      const rawStatus = _req.query['status'];
      const rawLimit  = _req.query['limit'];
      const rawCursor = _req.query['cursor'];

      const VALID_STATUSES: PaymentStatus[] = [
        'pending', 'submitting', 'paid', 'expired',
        'underpayment', 'wrong_asset', 'review_required', 'overpaid',
      ];

      // status — comma-separated or repeated query param
      let statuses: PaymentStatus[] | undefined;
      if (rawStatus !== undefined) {
        const requested = (Array.isArray(rawStatus) ? rawStatus : [rawStatus])
          .flatMap((s) => (typeof s === 'string' ? s.split(',') : []))
          .map((s) => s.trim())
          .filter(Boolean);
        const invalid = requested.filter((s) => !VALID_STATUSES.includes(s as PaymentStatus));
        if (invalid.length > 0) {
          sendApiError(res, 400, `Invalid status value(s): ${invalid.join(', ')}`);
          return;
        }
        statuses = requested as PaymentStatus[];
      }

      // limit — default 100, max 500
      const DEFAULT_LIMIT = 100;
      const MAX_LIMIT = 500;
      let limit = DEFAULT_LIMIT;
      if (rawLimit !== undefined) {
        const parsed = parseInt(String(rawLimit), 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
          sendApiError(res, 400, `limit must be an integer between 1 and ${MAX_LIMIT}`);
          return;
        }
        limit = parsed;
      }

      // cursor — orderId of the last item on the previous page
      let cursor: bigint | undefined;
      if (rawCursor !== undefined) {
        try {
          cursor = BigInt(String(rawCursor));
        } catch {
          sendApiError(res, 400, 'cursor must be a valid integer order ID');
          return;
        }
      }

      // ── Fetch ──────────────────────────────────────────────────────────────
      let sessions;
      if (statuses !== undefined) {
        // Use the indexed listByStatus path when a status filter is provided
        sessions = await sessionManager.listSessionsByStatus(statuses, { limit: limit + 1, cursor });
      } else {
        // No status filter — use the full list (always first page style)
        // We pass limit+1 to detect whether there is a next page
        const all = await sessionManager.listSessionsByStatus(VALID_STATUSES, { limit: limit + 1, cursor });
        sessions = all;
      }

      // Determine next cursor
      const hasMore = sessions.length > limit;
      const page = hasMore ? sessions.slice(0, limit) : sessions;
      const nextCursor = hasMore ? page[page.length - 1].orderId.toString() : null;

      res.json({
        sessions: page.map((s) => ({
          orderId: s.orderId.toString(),
          label: s.label,
          status: s.status,
          asset: s.asset,
          amount: s.amount,
          expiresAt: new Date(s.expiresAt).toISOString(),
          network: s.network,
        })),
        nextCursor,
      });
    } catch (err) {
      console.error('[checkout] GET /sessions error:', err);
      sendApiError(res, 500, 'Internal server error');
    }
  });

  // ─── GET /api/network ─────────────────────────────────────────────────────

  /**
   * Returns network info the widget needs to initialise the kit.
   * Keeps the widget config-free — it just knows the API URL.
   */
  router.get('/network', (_req: Request, res: Response) => {
    res.json({
      network,
      networkPassphrase: NETWORK_PASSPHRASES[network],
      horizonUrl: HORIZON_URLS[network],
    });
  });

  return router;
}
