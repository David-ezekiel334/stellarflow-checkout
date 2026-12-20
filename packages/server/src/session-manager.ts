/**
 * session-manager.ts
 *
 * Manages checkout sessions: creation, lookup, status updates.
 *
 * v1 storage: in-memory Map. This is intentional for the MVP —
 * the SessionStore interface makes it straightforward to swap in
 * a SQLite/Postgres/Redis store without changing any caller code.
 *
 * Review mechanism decision (v1): webhook callbacks.
 * Rationale: webhooks work for both self-hosted and SaaS storefronts,
 * require no persistent connection, and map directly onto the existing
 * patterns developers use with Stripe/PayPal. A dashboard view requires
 * a hosted frontend (out of scope for a widget library). Email requires
 * an email provider dependency. The webhook payload is documented in
 * ARCHITECTURE.md. In the demo, a simple console logger is used as the
 * webhook handler.
 */

import type {
  CheckoutSession,
  PaymentStatus,
  Asset,
  StellarNetwork,
} from '@stellarflow/core';
import { randomBytes } from 'crypto';

// ─── Store interface ──────────────────────────────────────────────────────────

export interface SessionStore {
  /**
   * Return the next available order ID, advancing whatever internal counter
   * the store maintains. For persistent stores (e.g. SQLite) the counter must
   * be seeded from the highest already-stored ID on construction so that a
   * process restart never re-issues an ID that is already in the database.
   */
  nextOrderId(): Promise<bigint>;
  create(session: CheckoutSession): Promise<void>;
  get(orderId: bigint): Promise<CheckoutSession | null>;
  updateStatus(orderId: bigint, status: PaymentStatus): Promise<void>;
  /**
   * Conditionally update status only when the current value is in
   * `expectedFrom`. Returns true if the update was applied, false if the
   * current status was not in `expectedFrom` (no change made).
   *
   * Implementations must check and write atomically:
   *   - InMemorySessionStore: single-threaded JS event loop makes this trivial.
   *   - SqliteSessionStore: uses `UPDATE … WHERE status IN (…)` and checks
   *     `changes` so the guard survives concurrent process restarts.
   */
  transitionStatus(
    orderId: bigint,
    expectedFrom: PaymentStatus[],
    to: PaymentStatus,
  ): Promise<boolean>;
  list(): Promise<CheckoutSession[]>;
  /**
   * Return sessions whose status is in `statuses`, ordered by orderId
   * ascending, with optional filters.
   *
   * @param statuses      Only sessions with these statuses are returned.
   * @param opts.expiredBefore  When set, only sessions whose expiresAt is
   *                      before this Unix-ms timestamp are included. Combined
   *                      with `statuses` using AND.
   * @param opts.limit    Maximum number of sessions to return (default 100).
   * @param opts.cursor   Exclusive lower bound on orderId (for pagination).
   *                      Pass the last returned orderId to get the next page.
   */
  listByStatus(
    statuses: PaymentStatus[],
    opts?: { expiredBefore?: number; limit?: number; cursor?: bigint },
  ): Promise<CheckoutSession[]>;
}

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<bigint, CheckoutSession>();
  private orderIdCounter = 1n;

  async nextOrderId(): Promise<bigint> {
    return this.orderIdCounter++;
  }

  async create(session: CheckoutSession): Promise<void> {
    this.sessions.set(session.orderId, { ...session });
  }

  async get(orderId: bigint): Promise<CheckoutSession | null> {
    return this.sessions.get(orderId) ?? null;
  }

  async updateStatus(orderId: bigint, status: PaymentStatus): Promise<void> {
    const session = this.sessions.get(orderId);
    if (session) {
      this.sessions.set(orderId, { ...session, status });
    }
  }

  async transitionStatus(
    orderId: bigint,
    expectedFrom: PaymentStatus[],
    to: PaymentStatus,
  ): Promise<boolean> {
    const session = this.sessions.get(orderId);
    if (!session) return false;
    if (!expectedFrom.includes(session.status)) return false;
    this.sessions.set(orderId, { ...session, status: to });
    return true;
  }

  async list(): Promise<CheckoutSession[]> {
    return Array.from(this.sessions.values());
  }

  async listByStatus(
    statuses: PaymentStatus[],
    opts: { expiredBefore?: number; limit?: number; cursor?: bigint } = {},
  ): Promise<CheckoutSession[]> {
    const { expiredBefore, limit = 100, cursor } = opts;
    const set = new Set(statuses);
    let results = Array.from(this.sessions.values()).filter((s) => {
      if (!set.has(s.status)) return false;
      if (expiredBefore !== undefined && s.expiresAt >= expiredBefore) return false;
      if (cursor !== undefined && s.orderId <= cursor) return false;
      return true;
    });
    results.sort((a, b) => (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0));
    return results.slice(0, limit);
  }

  clear(): void {
    this.sessions.clear();
  }
}

// ─── Webhook types ────────────────────────────────────────────────────────────

export type WebhookEvent =
  | { type: 'payment.confirmed'; session: CheckoutSession; txHash: string }
  | { type: 'payment.review_required'; session: CheckoutSession; txHash: string; reason: string }
  | { type: 'payment.underpayment'; session: CheckoutSession; txHash: string; reason: string }
  | { type: 'payment.overpaid'; session: CheckoutSession; txHash: string; reason: string; excessStroops: bigint }
  | { type: 'quote.expired'; session: CheckoutSession };

export type WebhookHandler = (event: WebhookEvent) => void | Promise<void>;

// ─── Session manager ──────────────────────────────────────────────────────────

export interface CreateSessionInput {
  asset: Asset;
  amount: string;
  destination: string;
  expiresAt: number;
  network: StellarNetwork;
  label?: string;
}

export class SessionManager {
  private readonly store: SessionStore;
  private readonly webhookHandlers: WebhookHandler[] = [];

  constructor(store: SessionStore) {
    this.store = store;
  }

  /**
   * Register a webhook handler. Multiple handlers are called in order.
   */
  onWebhook(handler: WebhookHandler): void {
    this.webhookHandlers.push(handler);
  }

  /**
   * Create a new checkout session. Assigns a unique numeric orderId.
   */
  async createSession(input: CreateSessionInput): Promise<CheckoutSession> {
    const orderId = await this.store.nextOrderId();
    const session: CheckoutSession = {
      orderId,
      label: input.label ?? `Order #${orderId}`,
      asset: input.asset,
      amount: input.amount,
      destination: input.destination,
      expiresAt: input.expiresAt,
      status: 'pending',
      network: input.network,
      // orderIds are small sequential MEMO_ID integers, so the session payload
      // (label, asset, amount) cannot be gated by the orderId itself. A per-
      // session random token is the capability that unlocks the full payload
      // on the status endpoint; it is never used on-chain.
      sessionToken: randomBytes(32).toString('hex'),
    };
    await this.store.create(session);
    return session;
  }

  async getSession(orderId: bigint): Promise<CheckoutSession | null> {
    return this.store.get(orderId);
  }

  async listSessions(): Promise<CheckoutSession[]> {
    return this.store.list();
  }

  /**
   * Return sessions filtered by status, with optional expiredBefore, cursor
   * and limit. Delegates to the store's listByStatus for efficient indexed
   * lookups.
   */
  async listSessionsByStatus(
    statuses: PaymentStatus[],
    opts?: { expiredBefore?: number; limit?: number; cursor?: bigint },
  ): Promise<CheckoutSession[]> {
    return this.store.listByStatus(statuses, opts);
  }

  /**
   * Update a session's status directly. Used by the submit endpoint to
   * transition to 'submitting' before calling Horizon, and to roll back to
   * 'pending' if Horizon rejects the transaction.
   */
  async updateStatus(orderId: bigint, status: PaymentStatus): Promise<void> {
    await this.store.updateStatus(orderId, status);
  }

  /**
   * Conditionally update a session's status only when its current value is in
   * `expectedFrom`. Returns true if the transition was applied, false if the
   * current status was not in `expectedFrom` (no change made).
   *
   * Use this instead of updateStatus at any call site where a concurrent
   * status change (e.g. the Horizon listener marking a session paid while a
   * submit rollback or expiry sweep is in flight) would produce incorrect
   * behaviour. The check and write are atomic within each store implementation.
   */
  async transitionStatus(
    orderId: bigint,
    expectedFrom: PaymentStatus[],
    to: PaymentStatus,
  ): Promise<boolean> {
    return this.store.transitionStatus(orderId, expectedFrom, to);
  }

  /**
   * Mark a session as expired and fire the quote.expired webhook exactly once.
   *
   * Uses transitionStatus(['pending','submitting'], 'expired') so the webhook
   * fires only when the transition actually happens. If the session is already
   * in a terminal state (e.g. 'paid') the transition returns false and the
   * webhook is never sent. This guard makes the method safe to call concurrently
   * from both the GET endpoint and the background sweep: whichever wins the
   * atomic transition fires the webhook; the other call returns silently.
   *
   * @returns true when the transition was applied and the event was fired,
   *          false when the session was already in a terminal state.
   */
  async markExpired(orderId: bigint): Promise<boolean> {
    const transitioned = await this.store.transitionStatus(
      orderId,
      ['pending', 'submitting'],
      'expired',
    );
    if (!transitioned) return false;
    const session = await this.store.get(orderId);
    if (session) {
      await this.fireWebhook({ type: 'quote.expired', session });
    }
    return true;
  }

  /**
   * Mark a session as paid and fire the payment.confirmed webhook.
   */
  async markPaid(orderId: bigint, txHash: string): Promise<void> {
    await this.store.updateStatus(orderId, 'paid');
    const session = await this.store.get(orderId);
    if (session) {
      await this.fireWebhook({ type: 'payment.confirmed', session, txHash });
    }
  }

  /**
   * Handle an overpayment: mark the session 'overpaid' and fire BOTH the
   * payment.confirmed and payment.overpaid webhooks, carrying the excess amount
   * so the merchant's system has a clear signal to initiate reconciliation/refund.
   *
   * Design decision: the session status is 'overpaid' — a distinct terminal
   * status from 'paid' — so polling clients (GET /api/checkout/:orderId) and
   * the widget can tell an overpayment apart from an exact payment without
   * subscribing to webhooks. Order fulfilment is still safe: payment.confirmed
   * fires first (consumers fulfil the order on it), and payment.overpaid follows
   * with the structured excessStroops field. Consumers that only listen for
   * payment.confirmed keep working unchanged.
   */
  async markOverpaid(
    orderId: bigint,
    txHash: string,
    reason: string,
    excessStroops: bigint,
  ): Promise<void> {
    await this.store.updateStatus(orderId, 'overpaid');
    const session = await this.store.get(orderId);
    if (session) {
      // First fire payment.confirmed so the merchant knows the order is fulfilled
      await this.fireWebhook({ type: 'payment.confirmed', session, txHash });
      // Then fire payment.overpaid so the merchant knows reconciliation is needed
      await this.fireWebhook({ type: 'payment.overpaid', session, txHash, reason, excessStroops });
    }
  }

  /**
   * Mark a session for manual review and fire the appropriate webhook.
   *
   * The status parameter is stored verbatim for the three review-class outcomes
   * (review_required, underpayment, wrong_asset) so polling clients can
   * distinguish them without subscribing to webhooks. The 'expired' variant is
   * mapped to 'review_required' in the store because the matcher returns
   * review_required with an expiry reason — 'expired' as a status is managed
   * by the sweep / GET endpoint expiry transition, not by payment events.
   */
  async markReviewRequired(
    orderId: bigint,
    txHash: string,
    reason: string,
    status: 'review_required' | 'underpayment' | 'wrong_asset' | 'expired',
  ): Promise<void> {
    await this.store.updateStatus(orderId, status === 'expired' ? 'review_required' : status);
    const session = await this.store.get(orderId);
    if (session) {
      if (status === 'underpayment') {
        await this.fireWebhook({
          type: 'payment.underpayment',
          session,
          txHash,
          reason,
        });
      } else {
        await this.fireWebhook({
          type: 'payment.review_required',
          session,
          txHash,
          reason,
        });
      }
    }
  }

  /**
   * Fire a payment.review_required webhook for an already-terminal session
   * WITHOUT updating the stored status.
   *
   * Used when a late payment arrives for an expired session: the merchant
   * must learn about it, but the session status must stay as 'expired'.
   */
  async fireReviewWebhookOnly(
    orderId: bigint,
    txHash: string,
    reason: string,
    reviewStatus: 'review_required' | 'underpayment' | 'wrong_asset',
  ): Promise<void> {
    const session = await this.store.get(orderId);
    if (!session) return;

    const eventType =
      reviewStatus === 'underpayment'
        ? 'payment.underpayment'
        : 'payment.review_required';

    await this.fireWebhook({
      type: eventType,
      session,
      txHash,
      reason,
    });
  }

  private async fireWebhook(event: WebhookEvent): Promise<void> {
    for (let i = 0; i < this.webhookHandlers.length; i++) {
      try {
        await Promise.resolve(this.webhookHandlers[i](event));
      } catch (err) {
        console.error(
          `[session-manager] webhook handler ${i} threw for event type "${event.type}":`,
          err,
        );
      }
    }
  }
}
