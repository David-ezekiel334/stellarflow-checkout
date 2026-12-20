/**
 * payment-processor.ts
 *
 * Orchestrates the flow: incoming PaymentEvent → memo match → session update → webhook.
 *
 * This is the "glue" layer between the Horizon listener and the session store.
 * It holds the IdempotencyStore and calls matchPayment() for each event.
 */

import {
  matchPayment,
  InMemoryIdempotencyStore,
  type IdempotencyStore,
  type PaymentEvent,
} from '@stellarflow/core';
import type { SessionManager } from './session-manager';

export interface PaymentProcessorOptions {
  /** Inject a custom idempotency store. Defaults to InMemoryIdempotencyStore. */
  idempotencyStore?: IdempotencyStore;
  /** Amount tolerance in stroops. Default: 0 */
  amountToleranceStroops?: bigint;
}

export class PaymentProcessor {
  private readonly sessionManager: SessionManager;
  private readonly store: IdempotencyStore;
  private readonly toleranceStroops: bigint;

  constructor(sessionManager: SessionManager, opts: PaymentProcessorOptions = {}) {
    this.sessionManager = sessionManager;
    this.store = opts.idempotencyStore ?? new InMemoryIdempotencyStore();
    this.toleranceStroops = opts.amountToleranceStroops ?? 0n;
  }

  /**
   * Process a single incoming PaymentEvent.
   * Looks up the session by memo ID, runs the matcher, and updates session status.
   *
   * If no session is found for the memo, the event is silently ignored —
   * this is expected for payments not addressed to any open session.
   */
  async process(event: PaymentEvent): Promise<void> {
    // Only process MEMO_ID events (our scheme)
    if (event.memo.type !== 'id') {
      return;
    }

    const session = await this.sessionManager.getSession(event.memo.value);
    if (!session) {
      // No open session for this memo — not our payment
      return;
    }

    // For terminal statuses where the merchant may still want to know about
    // additional money arriving (paid, overpaid, underpayment, wrong_asset,
    // review_required), run matchPayment for idempotency + relevance checking
    // and fire a review webhook if the payment is new and related. The stored
    // status is never changed — this is a notification-only path.
    const terminalReviewStatuses: ReadonlySet<string> = new Set([
      'paid', 'overpaid', 'underpayment', 'wrong_asset', 'review_required',
    ]);

    if (terminalReviewStatuses.has(session.status)) {
      const result = await matchPayment(session, event, this.store, Date.now(), {
        amountToleranceStroops: this.toleranceStroops,
      });
      // Fire a review webhook only when the payment is new (not duplicate) and
      // is actually related to this session (not a memo mismatch or wrong dest).
      // 'pending' result covers memo mismatch, duplicate, and destination mismatch —
      // those produce nothing.
      if (result.status !== 'pending') {
        await this.sessionManager.fireReviewWebhookOnly(
          session.orderId,
          event.txHash,
          `additional payment received for session in status "${session.status}"`,
          'review_required',
        );
      }
      return;
    }

    // Process pending, submitting, and expired sessions.
    // 'submitting' means the tx was sent to Horizon via the in-browser path and
    // we are waiting for the SSE listener to confirm it on-chain.
    // 'expired' sessions are processed to surface late payments for merchant review:
    // the session status stays expired; the matcher result fires a webhook so the
    // merchant always learns that money arrived for a closed quote.
    if (
      session.status !== 'pending' &&
      session.status !== 'submitting' &&
      session.status !== 'expired'
    ) {
      return;
    }

    const result = await matchPayment(session, event, this.store, Date.now(), {
      amountToleranceStroops: this.toleranceStroops,
    });

    // For expired sessions: surface the payment outcome via webhook but do NOT
    // change the stored status — the merchant must decide manually what to do
    // with funds that arrived after the quote window closed.
    if (session.status === 'expired') {
      if (result.matched || result.status === 'overpaid') {
        // A matched or overpaid late payment fires a review webhook so the merchant
        // knows money arrived. We use fireReviewWebhookOnly to fire the webhook without
        // touching the status (the status stays expired in the store).
        // We pass the idempotency guard implicitly: matchPayment already checked the
        // txHash against the idempotency store, so duplicates are filtered before here.
        await this.sessionManager.fireReviewWebhookOnly(
          session.orderId,
          event.txHash,
          result.matched ? 'late payment: arrived after quote expiry' : result.reason,
          'review_required',
        );
      } else if (
        result.status === 'review_required' ||
        result.status === 'underpayment' ||
        result.status === 'wrong_asset'
      ) {
        await this.sessionManager.fireReviewWebhookOnly(
          session.orderId,
          event.txHash,
          result.reason,
          result.status,
        );
      }
      // For 'pending' results (memo mismatch, duplicate, destination mismatch),
      // we do nothing — not our payment.
      return;
    }

    if (result.matched) {
      await this.sessionManager.markPaid(session.orderId, event.txHash);
    } else if (result.status === 'overpaid') {
      // excessStroops is a structured typed field on the MatchResult — no parsing needed.
      await this.sessionManager.markOverpaid(
        session.orderId,
        event.txHash,
        result.reason,
        result.excessStroops,
      );
    } else if (
      result.status === 'review_required' ||
      result.status === 'underpayment' ||
      result.status === 'wrong_asset'
    ) {
      await this.sessionManager.markReviewRequired(
        session.orderId,
        event.txHash,
        result.reason,
        result.status,
      );
    }
    // For 'pending' results (memo mismatch, duplicate, destination mismatch),
    // we do nothing — these are not errors, just not our payment.
  }
}
