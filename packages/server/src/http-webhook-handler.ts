/**
 * http-webhook-handler.ts
 *
 * HTTP webhook delivery with HMAC-SHA256 signing.
 *
 * `createHttpWebhookHandler()` returns a `WebhookHandler` that POSTs the
 * serialised event as JSON to the configured URL with an
 * `X-StellarFlow-Signature: sha256=<hex>` header computed over the exact body
 * bytes sent, so receivers can verify authenticity with the shared secret.
 *
 * Delivery failures (non-2xx responses, network errors, timeouts) are logged
 * and swallowed: webhook delivery must never propagate an exception into
 * `SessionManager`'s payment pipeline.
 */

import { createHmac } from 'node:crypto';
import type { WebhookEvent, WebhookHandler } from './session-manager';

export interface HttpWebhookHandlerOptions {
  /** Target URL to POST the event JSON to. */
  url: string;
  /** Shared HMAC-SHA256 secret used to sign the body. */
  secret: string;
  /** Request timeout in ms (default 10_000). */
  timeoutMs?: number;
  /** Fetch implementation — injectable for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Compute the lowercase hex HMAC-SHA256 digest of `body` under `secret`.
 * The signature header carries this value prefixed with "sha256=".
 */
export function computeSignature(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

/**
 * Serialise a WebhookEvent to a JSON string.
 *
 * `JSON.stringify` cannot serialise BigInt, so bigint fields (for example the
 * `excessStroops` of an overpayment event) are converted to strings first —
 * preserving the exact value beyond Number.MAX_SAFE_INTEGER.
 */
function serialiseEvent(event: WebhookEvent): string {
  return JSON.stringify(event, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value);
}

/**
 * Create a webhook handler that delivers events over HTTP POST with an
 * HMAC-SHA256 signature header.
 */
export function createHttpWebhookHandler(opts: HttpWebhookHandlerOptions): WebhookHandler {
  const { url, secret, timeoutMs = 10_000, fetchImpl = fetch } = opts;

  return async (event: WebhookEvent): Promise<void> => {
    const body = serialiseEvent(event);
    const signature = computeSignature(secret, body);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-StellarFlow-Signature': `sha256=${signature}`,
        },
        body,
        signal: controller.signal,
      });

      if (!response.ok) {
        console.error(
          `[webhook] delivery to ${url} failed: HTTP ${response.status} ${response.statusText}`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[webhook] delivery to ${url} failed: ${message}`);
    } finally {
      clearTimeout(timer);
    }
  };
}
