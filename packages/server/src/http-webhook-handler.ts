/**
 * http-webhook-handler.ts
 *
 * HTTP delivery for SessionManager webhook events.
 *
 * createHttpWebhookHandler({ url, secret, timeoutMs?, fetchImpl? }) returns a
 * WebhookHandler that:
 *   - POSTs the JSON-serialised event to the configured URL
 *   - Sets X-StellarFlow-Signature: sha256=<hex> (HMAC-SHA256 of the exact
 *     request body bytes, computed with Node's built-in crypto)
 *   - Serialises BigInt values as strings so JSON.stringify never throws
 *   - Swallows every delivery error (non-2xx, network throw, timeout abort) and
 *     logs it to stderr, so SessionManager is never disrupted by a slow or
 *     broken merchant endpoint
 *   - Enforces a configurable request timeout via AbortController (default 5s)
 *
 * fetchImpl is injectable so tests can intercept delivery without live network.
 */

import { createHmac } from 'node:crypto';
import type { WebhookEvent, WebhookHandler } from './session-manager';

export interface HttpWebhookHandlerOptions {
  /** Merchant endpoint that receives webhook POSTs. */
  url: string;
  /** Shared HMAC-SHA256 secret used to sign the request body. */
  secret: string;
  /** Request timeout in milliseconds. Defaults to 5000. */
  timeoutMs?: number;
  /** Injectable fetch for testing. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Compute the HMAC-SHA256 hex digest of `body` with `secret`.
 * The exported form is the bare hex digest; callers prepend "sha256=" when
 * building the X-StellarFlow-Signature header.
 */
export function computeSignature(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

/** JSON.stringify replacer: BigInt values become decimal strings. */
function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

export function createHttpWebhookHandler(opts: HttpWebhookHandlerOptions): WebhookHandler {
  const { url, secret, timeoutMs = 5_000, fetchImpl = fetch } = opts;

  return async (event: WebhookEvent): Promise<void> => {
    // Serialise once: the exact bytes signed are the exact bytes sent.
    const body = JSON.stringify(event, bigintReplacer);
    const signature = `sha256=${computeSignature(secret, body)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-StellarFlow-Signature': signature,
        },
        body,
        signal: controller.signal,
      });

      if (!res.ok) {
        console.error(
          `[webhook] delivery to ${url} failed: HTTP ${res.status} ${res.statusText ?? ''}`.trim()
        );
      }
    } catch (err) {
      // Delivery errors must never propagate into SessionManager. Log and move on.
      console.error(`[webhook] delivery to ${url} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  };
}
