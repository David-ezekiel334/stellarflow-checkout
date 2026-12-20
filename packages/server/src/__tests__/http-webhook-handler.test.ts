/**
 * http-webhook-handler.test.ts
 *
 * Tests for createHttpWebhookHandler(), computeSignature(), and
 * verifyWebhookSignature().
 *
 * All HTTP calls are intercepted via an injected fake fetch — no live network
 * calls are made. The tests verify:
 *   1. The correct endpoint and headers are sent.
 *   2. The X-StellarFlow-Signature header is sha256=<correct-hex>.
 *   3. Delivery errors (non-2xx, network throw) do not propagate into the caller.
 *   4. AbortController timeout fires when fetchImpl never resolves.
 *   5. verifyWebhookSignature covers the full acceptance-criteria matrix.
 */

import { createHmac } from 'node:crypto';
import { createHttpWebhookHandler, computeSignature, verifyWebhookSignature } from '../http-webhook-handler';
import type { WebhookEvent } from '../session-manager';
import type { CheckoutSession } from '@stellarflow/core';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeSession(): CheckoutSession {
  return {
    orderId: 1234n,
    status: 'paid',
    asset: { code: 'XLM' },
    amount: '10.0000000',
    destination: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    expiresAt: Date.now() + 60_000,
    network: 'testnet',
  } as unknown as CheckoutSession;
}

function makeEvent(): WebhookEvent {
  return {
    type: 'payment.confirmed',
    session: makeSession(),
    txHash: 'abc123',
  };
}

function okResponse(): Response {
  return { ok: true, status: 200, statusText: 'OK' } as unknown as Response;
}

function errorResponse(status: number, statusText: string): Response {
  return { ok: false, status, statusText } as unknown as Response;
}

// ─── computeSignature ─────────────────────────────────────────────────────────

describe('computeSignature', () => {
  it('produces the correct HMAC-SHA256 hex digest', () => {
    const secret = 'test-secret';
    const body = '{"hello":"world"}';
    const expected = createHmac('sha256', secret).update(body, 'utf8').digest('hex');
    expect(computeSignature(secret, body)).toBe(expected);
  });

  it('produces different digests for different secrets', () => {
    const body = '{"hello":"world"}';
    expect(computeSignature('secret-a', body)).not.toBe(computeSignature('secret-b', body));
  });
});

// ─── createHttpWebhookHandler — happy path ────────────────────────────────────

describe('createHttpWebhookHandler — happy path', () => {
  it('POSTs JSON to the configured URL with correct Content-Type and signature', async () => {
    const fakeFetch = jest.fn().mockResolvedValue(okResponse());
    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'my-secret',
      fetchImpl: fakeFetch,
    });

    const event = makeEvent();
    await handler(event);

    expect(fakeFetch).toHaveBeenCalledTimes(1);
    const [url, init] = fakeFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://example.com/webhook');
    expect(init.method).toBe('POST');

    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');

    // Verify the signature matches what we'd compute independently.
    const body = init.body as string;
    const expectedSig = `sha256=${computeSignature('my-secret', body)}`;
    expect(headers['X-StellarFlow-Signature']).toBe(expectedSig);
  });

  it('serialises BigInt excessStroops as a string in the JSON body', async () => {
    const fakeFetch = jest.fn().mockResolvedValue(okResponse());
    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      fetchImpl: fakeFetch,
    });

    const overpaidEvent: WebhookEvent = {
      type: 'payment.overpaid',
      session: makeSession(),
      txHash: 'abc123',
      reason: 'overpaid',
      excessStroops: 9007199254740993n,
    };
    await handler(overpaidEvent);

    const [, init] = fakeFetch.mock.calls[0] as [string, RequestInit];
    const parsed = JSON.parse(init.body as string);
    expect(typeof parsed.excessStroops).toBe('string');
    expect(parsed.excessStroops).toBe('9007199254740993');
  });

  it('signature is computed over the exact bytes sent in the body', async () => {
    const fakeFetch = jest.fn().mockResolvedValue(okResponse());
    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'exact-bytes',
      fetchImpl: fakeFetch,
    });

    await handler(makeEvent());

    const [, init] = fakeFetch.mock.calls[0] as [string, RequestInit];
    const body = init.body as string;
    const headers = init.headers as Record<string, string>;
    const sigHeader = headers['X-StellarFlow-Signature'];

    // Recompute from the raw body bytes sent — must match the header exactly.
    const recomputed = `sha256=${createHmac('sha256', 'exact-bytes').update(body, 'utf8').digest('hex')}`;
    expect(sigHeader).toBe(recomputed);
  });
});

// ─── createHttpWebhookHandler — error handling ───────────────────────────────

describe('createHttpWebhookHandler — error handling', () => {
  it('swallows a non-2xx response and does not throw', async () => {
    const fakeFetch = jest.fn().mockResolvedValue(errorResponse(500, 'Internal Server Error'));
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      retryDelaysMs: [], // disable retrying so the test completes without delays
      fetchImpl: fakeFetch,
    });

    // Must not throw — delivery errors must not propagate into SessionManager.
    await expect(handler(makeEvent())).resolves.toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('500'));

    consoleSpy.mockRestore();
  });

  it('swallows a network error (fetch throws) and does not propagate', async () => {
    const fakeFetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      retryDelaysMs: [], // disable retrying so the test completes without delays
      fetchImpl: fakeFetch,
    });

    await expect(handler(makeEvent())).resolves.toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));

    consoleSpy.mockRestore();
  });

  it('aborts the request and swallows the error when timeoutMs elapses', async () => {
    jest.useFakeTimers();

    // A fetch that never resolves until it is aborted.
    const fakeFetch = jest.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal as AbortSignal;
          signal.addEventListener('abort', () => reject(new DOMException('The user aborted a request.', 'AbortError')));
        }),
    );
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      timeoutMs: 100,
      retryDelaysMs: [], // disable retrying so only one attempt is made
      fetchImpl: fakeFetch,
    });

    const promise = handler(makeEvent());
    await jest.runAllTimersAsync();
    await expect(promise).resolves.toBeUndefined();

    consoleSpy.mockRestore();
    jest.useRealTimers();
  });
});

// ─── createHttpWebhookHandler — retry behaviour ───────────────────────────

describe('createHttpWebhookHandler — retry behaviour', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('succeeds on the second attempt after one 503', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let callCount = 0;
    const fakeFetch = jest.fn().mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return errorResponse(503, 'Service Unavailable');
      return okResponse();
    });

    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      retryDelaysMs: [0],
      fetchImpl: fakeFetch,
    });

    const promise = handler(makeEvent());
    // Advance timers to let the retry delay resolve.
    await jest.runAllTimersAsync();
    await promise;

    expect(fakeFetch).toHaveBeenCalledTimes(2);
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('exhausts all three attempts and logs only the final failure', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const fakeFetch = jest.fn().mockResolvedValue(errorResponse(503, 'Service Unavailable'));

    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      retryDelaysMs: [0, 0],
      fetchImpl: fakeFetch,
    });

    const promise = handler(makeEvent());
    await jest.runAllTimersAsync();
    await promise;

    expect(fakeFetch).toHaveBeenCalledTimes(3);
    expect(consoleSpy).toHaveBeenCalledTimes(1);
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('3 attempt'));
    consoleSpy.mockRestore();
  });

  it('a 400 response produces exactly one call and no retry', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const fakeFetch = jest.fn().mockResolvedValue(errorResponse(400, 'Bad Request'));

    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      retryDelaysMs: [0, 0],
      fetchImpl: fakeFetch,
    });

    const promise = handler(makeEvent());
    await jest.runAllTimersAsync();
    await promise;

    expect(fakeFetch).toHaveBeenCalledTimes(1);
    consoleSpy.mockRestore();
  });

  it('the delivery-id header is identical across retry attempts and differs between two separate events', async () => {
    // First event: fail twice then succeed to exercise multiple attempts.
    let attempt = 0;
    const fakeFetch = jest.fn().mockImplementation(async () => {
      attempt++;
      if (attempt <= 2) return errorResponse(503, 'Unavailable');
      return okResponse();
    });

    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      retryDelaysMs: [0, 0],
      fetchImpl: fakeFetch,
    });

    const promise1 = handler(makeEvent());
    await jest.runAllTimersAsync();
    await promise1;

    // All three calls for the first event must share the same delivery-id.
    const calls = fakeFetch.mock.calls as [string, RequestInit][];
    const ids1 = calls.slice(0, 3).map((c) => (c[1].headers as Record<string, string>)['X-StellarFlow-Delivery-Id']);
    expect(ids1[0]).toBe(ids1[1]);
    expect(ids1[1]).toBe(ids1[2]);

    // Second event: succeeds immediately.
    fakeFetch.mockReset();
    fakeFetch.mockResolvedValue(okResponse());
    const promise2 = handler(makeEvent());
    await jest.runAllTimersAsync();
    await promise2;

    const id2 = (fakeFetch.mock.calls[0] as [string, RequestInit])[1];
    const deliveryId2 = (id2.headers as Record<string, string>)['X-StellarFlow-Delivery-Id'];

    // The two events must have different delivery IDs.
    expect(deliveryId2).not.toBe(ids1[0]);
  });

  it('a thrown fetch error retries like a 5xx', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let callCount = 0;
    const fakeFetch = jest.fn().mockImplementation(async () => {
      callCount++;
      if (callCount === 1) throw new Error('ECONNREFUSED');
      return okResponse();
    });

    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: 'secret',
      retryDelaysMs: [0],
      fetchImpl: fakeFetch,
    });

    const promise = handler(makeEvent());
    await jest.runAllTimersAsync();
    await promise;

    expect(fakeFetch).toHaveBeenCalledTimes(2);
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});

// ─── verifyWebhookSignature ───────────────────────────────────────────────────

describe('verifyWebhookSignature', () => {
  const SECRET = 'my-webhook-secret';
  const BODY = '{"type":"payment.confirmed","session":{"orderId":"1"}}';

  function makeHeader(secret = SECRET, body = BODY): string {
    return `sha256=${computeSignature(secret, body)}`;
  }

  it('returns true for a valid signature', () => {
    expect(verifyWebhookSignature(SECRET, BODY, makeHeader())).toBe(true);
  });

  it('returns true when rawBody is a Buffer', () => {
    expect(verifyWebhookSignature(SECRET, Buffer.from(BODY, 'utf8'), makeHeader())).toBe(true);
  });

  it('returns false when the body has been tampered', () => {
    const tampered = BODY.replace('payment.confirmed', 'payment.review_required');
    expect(verifyWebhookSignature(SECRET, tampered, makeHeader())).toBe(false);
  });

  it('returns false when the wrong secret is used for verification', () => {
    const header = makeHeader('wrong-secret');
    expect(verifyWebhookSignature(SECRET, BODY, header)).toBe(false);
  });

  it('returns false when the signature header is undefined', () => {
    expect(verifyWebhookSignature(SECRET, BODY, undefined)).toBe(false);
  });

  it('returns false when the signature header is an empty string', () => {
    expect(verifyWebhookSignature(SECRET, BODY, '')).toBe(false);
  });

  it('returns false when the header lacks the sha256= prefix', () => {
    // Strip the prefix so it looks like a bare hex digest
    const bare = makeHeader().replace('sha256=', '');
    expect(verifyWebhookSignature(SECRET, BODY, bare)).toBe(false);
  });

  it('returns false for a wrong-length digest (even with the sha256= prefix)', () => {
    // A truncated digest is a different length → length-mismatch guard fires.
    const truncated = 'sha256=abc123';
    expect(verifyWebhookSignature(SECRET, BODY, truncated)).toBe(false);
  });

  it('round-trip: sign with computeSignature and verify with verifyWebhookSignature', () => {
    // This exercises the full round-trip the issue requires.
    const handler = createHttpWebhookHandler({
      url: 'https://example.com/webhook',
      secret: SECRET,
      retryDelaysMs: [],
      fetchImpl: jest.fn().mockResolvedValue({ ok: true, status: 200, statusText: 'OK' } as unknown as Response),
    });
    void handler; // handler existence proves createHttpWebhookHandler compiled

    const body = JSON.stringify({ type: 'payment.confirmed', orderId: '42' });
    const header = `sha256=${computeSignature(SECRET, body)}`;
    expect(verifyWebhookSignature(SECRET, body, header)).toBe(true);
    expect(verifyWebhookSignature('other-secret', body, header)).toBe(false);
  });
});
