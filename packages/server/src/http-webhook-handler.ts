/**
 * http-webhook-handler.ts
 *
 * HTTP delivery for SessionManager webhook events.
 *
 * createHttpWebhookHandler({ url, secret, timeoutMs?, retryDelaysMs?, fetchImpl? })
 * returns a WebhookHandler that:
 *   - POSTs the JSON-serialised event to the configured URL
 *   - Sets X-StellarFlow-Signature: sha256=<hex> (HMAC-SHA256 of the exact
 *     request body bytes, computed with Node's built-in crypto)
 *   - Sets X-StellarFlow-Delivery-Id: <hex> (16 random bytes, fixed per event,
 *     identical across retry attempts) so receivers can deduplicate retries
 *   - Serialises BigInt values as strings so JSON.stringify never throws
 *   - Retries up to 3 total attempts (initial + 2 retries) with delays of
 *     1 s then 5 s between attempts (overridable via retryDelaysMs option)
 *   - Retries on network/abort errors and 5xx responses
 *   - Does NOT retry on non-5xx 4xx responses (permanent rejection)
 *   - Logs only the final failure; swallows all delivery errors so
 *     SessionManager is never disrupted by a slow or broken merchant endpoint
 *   - Enforces a configurable per-attempt timeout via AbortController (default 5s)
 *
 * fetchImpl is injectable so tests can intercept delivery without live network.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { WebhookEvent, WebhookHandler } from './session-manager';

export interface HttpWebhookHandlerOptions {
  /** Merchant endpoint that receives webhook POSTs. */
  url: string;
  /** Shared HMAC-SHA256 secret used to sign the request body. */
  secret: string;
  /** Request timeout in milliseconds. Defaults to 5000. */
  timeoutMs?: number;
  /**
   * Delays in milliseconds between retry attempts.
   * Default: [1000, 5000] — two retries with 1 s then 5 s gaps (3 total attempts).
   * Pass [] to disable retrying entirely.
   */
  retryDelaysMs?: number[];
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

/**
 * Verify an X-StellarFlow-Signature header value against the raw request body.
 *
 * Returns true only when:
 *   - `signatureHeader` is present and starts with the "sha256=" prefix, and
 *   - the HMAC-SHA256 of `rawBody` using `secret` matches the digest in the
 *     header, compared with `timingSafeEqual` to prevent timing-oracle attacks.
 *
 * Length mismatches are handled safely: when the two buffers differ in length
 * the function returns false without calling `timingSafeEqual` (which would
 * throw on unequal-length inputs).
 *
 * @param secret         The shared HMAC secret — must match the value passed
 *                       to `createHttpWebhookHandler`.
 * @param rawBody        The unmodified request body bytes, as a Buffer or the
 *                       UTF-8 string read from the socket before JSON parsing.
 *                       Re-serialising a parsed object may change whitespace
 *                       and produce a different digest.
 * @param signatureHeader The full value of the X-StellarFlow-Signature header,
 *                       e.g. "sha256=abc123…".
 */
export function verifyWebhookSignature(
  secret: string,
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const bodyStr = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = `sha256=${computeSignature(secret, bodyStr)}`;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** JSON.stringify replacer: BigInt values become decimal strings. */
function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

/** Promise that resolves after `ms` milliseconds. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createHttpWebhookHandler(opts: HttpWebhookHandlerOptions): WebhookHandler {
  const {
    url,
    secret,
    timeoutMs = 5_000,
    retryDelaysMs = [1_000, 5_000],
    fetchImpl = fetch,
  } = opts;

  return async (event: WebhookEvent): Promise<void> => {
    // Serialise once: the exact bytes signed are the exact bytes sent on every attempt.
    const body = JSON.stringify(event, bigintReplacer);
    const signature = `sha256=${computeSignature(secret, body)}`;

    // One delivery ID per event, identical across all retry attempts so the
    // receiver can deduplicate retried deliveries.
    const deliveryId = randomBytes(16).toString('hex');

    const maxAttempts = 1 + retryDelaysMs.length;
    let lastError: string | undefined;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let shouldRetry = false;

      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-StellarFlow-Signature': signature,
            'X-StellarFlow-Delivery-Id': deliveryId,
          },
          body,
          signal: controller.signal,
        });

        if (res.ok) {
          // Successful delivery — done.
          return;
        }

        // 5xx: retryable. Non-5xx 4xx: permanent rejection, do not retry.
        if (res.status >= 500) {
          lastError = `HTTP ${res.status} ${res.statusText ?? ''}`.trim();
          shouldRetry = true;
        } else {
          // Permanent failure (4xx) — log immediately and stop.
          console.error(
            `[webhook] delivery to ${url} failed: HTTP ${res.status} ${res.statusText ?? ''}`.trim()
          );
          return;
        }
      } catch (err) {
        // Network/abort error — treat as retryable (same as 5xx).
        lastError = err instanceof Error ? err.message : String(err);
        shouldRetry = true;
      } finally {
        clearTimeout(timer);
      }

      if (shouldRetry && attempt < maxAttempts - 1) {
        // Wait before the next attempt.
        await delay(retryDelaysMs[attempt]!);
      }
    }

    // All attempts exhausted — log only the final failure.
    console.error(
      `[webhook] delivery to ${url} failed after ${maxAttempts} attempt${maxAttempts === 1 ? '' : 's'}: ${lastError ?? 'unknown error'}`
    );
  };
}
