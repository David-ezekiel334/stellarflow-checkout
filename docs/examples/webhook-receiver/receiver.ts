/**
 * receiver.ts — Express webhook-receiver example for StellarFlow Checkout
 *
 * Shows how to:
 *   1. Accept POST requests with the raw body bytes (express.raw) so the
 *      HMAC digest is computed over the exact bytes that were signed.
 *   2. Verify the X-StellarFlow-Signature header using verifyWebhookSignature
 *      from @stellarflow/server.
 *   3. Deduplicate retried deliveries using the X-StellarFlow-Delivery-Id
 *      header (the sender re-uses the same ID on every retry attempt).
 *   4. Handle each webhook event type with a typed switch.
 *
 * Key point: use express.raw({ type: 'application/json' }) — NOT express.json().
 * Re-serialising a parsed object can change whitespace and produce a different
 * digest, silently breaking verification.
 *
 * Run the typecheck:
 *   npx tsc -p docs/examples/webhook-receiver/tsconfig.json --noEmit
 */

import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { verifyWebhookSignature, type WebhookEvent } from '@stellarflow/server';

// ─── In-memory seen-IDs store ─────────────────────────────────────────────────
//
// In production replace this with a database-backed set so deduplication
// survives process restarts.  Store IDs for at least as long as the sender's
// retry window (default: initial + 2 retries over ~6 seconds).

const seenDeliveryIds = new Set<string>();

// ─── App ──────────────────────────────────────────────────────────────────────

const app = express();

/**
 * POST /webhook
 *
 * Accepts StellarFlow webhook deliveries.  The route uses express.raw so the
 * body arrives as a Buffer — a prerequisite for correct signature verification.
 */
app.post(
  '/webhook',
  express.raw({ type: 'application/json' }),
  (req: Request, res: Response): void => {
    // ── 1. Verify the HMAC signature ─────────────────────────────────────────

    const signatureHeader = req.headers['x-stellarflow-signature'] as string | undefined;
    const secret = process.env.WEBHOOK_SECRET ?? '';

    if (!verifyWebhookSignature(secret, req.body as Buffer, signatureHeader)) {
      res.status(401).json({ error: 'Invalid signature' });
      return;
    }

    // ── 2. Deduplicate retried deliveries ────────────────────────────────────

    const deliveryId = req.headers['x-stellarflow-delivery-id'] as string | undefined;
    if (deliveryId) {
      if (seenDeliveryIds.has(deliveryId)) {
        // Already processed — acknowledge without acting again.
        res.sendStatus(200);
        return;
      }
      seenDeliveryIds.add(deliveryId);
    }

    // ── 3. Parse the body ────────────────────────────────────────────────────

    let event: WebhookEvent;
    try {
      event = JSON.parse((req.body as Buffer).toString('utf8')) as WebhookEvent;
    } catch {
      res.status(400).json({ error: 'Invalid JSON body' });
      return;
    }

    // ── 4. Handle each event type ────────────────────────────────────────────

    switch (event.type) {
      case 'payment.confirmed':
        console.log(
          `[webhook] payment.confirmed orderId=${event.session.orderId} txHash=${event.txHash}`,
        );
        // Fulfil the order in your system here.
        break;

      case 'payment.overpaid':
        console.log(
          `[webhook] payment.overpaid orderId=${event.session.orderId}` +
          ` excessStroops=${event.excessStroops} txHash=${event.txHash}`,
        );
        // Order is fulfilled (payment.confirmed fires first).
        // Initiate refund of the excess amount to the customer.
        break;

      case 'payment.underpayment':
        console.log(
          `[webhook] payment.underpayment orderId=${event.session.orderId}` +
          ` reason="${event.reason}"`,
        );
        // Contact customer to request the balance, or refund what they sent.
        break;

      case 'payment.review_required':
        console.log(
          `[webhook] payment.review_required orderId=${event.session.orderId}` +
          ` reason="${event.reason}"`,
        );
        // Manual review needed (wrong asset, late payment for expired session, etc.).
        break;

      case 'quote.expired':
        console.log(
          `[webhook] quote.expired orderId=${event.session.orderId}`,
        );
        // Release any reserved stock or inventory held for this order.
        break;

      default: {
        // Exhaustiveness guard — catches new event types added in future versions.
        const _exhaustive: never = event;
        console.warn('[webhook] unhandled event type:', (_exhaustive as WebhookEvent).type);
      }
    }

    res.sendStatus(200);
  },
);

// Export without calling app.listen() so the TypeScript compiler can typecheck
// this file without side effects.
export { app };
