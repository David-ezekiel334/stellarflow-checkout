/**
 * session-manager.test.ts
 *
 * Unit tests for SessionManager and InMemorySessionStore covering:
 *   - Session creation, retrieval, and listing
 *   - Status transitions (markPaid, markOverpaid, markReviewRequired, updateStatus)
 *   - Webhook firing (confirmed, overpaid, review_required, underpayment)
 *   - Multiple webhook handlers called in order
 *   - InMemorySessionStore isolation
 */

import { SessionManager, InMemorySessionStore } from '../session-manager';
import type { WebhookEvent } from '../session-manager';

const MERCHANT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const NOW = Date.now();

function makeManager() {
  const store = new InMemorySessionStore();
  const manager = new SessionManager(store);
  const webhooks: WebhookEvent[] = [];
  manager.onWebhook((e) => { webhooks.push(e); });
  return { store, manager, webhooks };
}

async function createSession(manager: SessionManager, overrides: Partial<{
  amount: string;
  asset: { code: 'XLM' } | { code: 'USDC'; issuer: string };
  expiresAt: number;
}> = {}) {
  return manager.createSession({
    asset: overrides.asset ?? { code: 'XLM' },
    amount: overrides.amount ?? '100.0000000',
    destination: MERCHANT,
    expiresAt: overrides.expiresAt ?? NOW + 300_000,
    network: 'testnet',
  });
}

// ─── InMemorySessionStore ─────────────────────────────────────────────────────

describe('InMemorySessionStore', () => {
  it('returns null for an unknown orderId', async () => {
    const store = new InMemorySessionStore();
    expect(await store.get(999n)).toBeNull();
  });

  it('creates and retrieves a session', async () => {
    const store = new InMemorySessionStore();
    const session = {
      orderId: 1n,
      label: 'Test',
      asset: { code: 'XLM' as const },
      amount: '10.0',
      destination: MERCHANT,
      expiresAt: NOW + 300_000,
      status: 'pending' as const,
      network: 'testnet' as const,
    };
    await store.create(session);
    const retrieved = await store.get(1n);
    expect(retrieved).toEqual(session);
  });

  it('updateStatus changes the session status', async () => {
    const store = new InMemorySessionStore();
    const session = {
      orderId: 1n,
      label: 'Test',
      asset: { code: 'XLM' as const },
      amount: '10.0',
      destination: MERCHANT,
      expiresAt: NOW + 300_000,
      status: 'pending' as const,
      network: 'testnet' as const,
    };
    await store.create(session);
    await store.updateStatus(1n, 'paid');
    expect((await store.get(1n))!.status).toBe('paid');
  });

  it('updateStatus is a no-op for unknown orderId', async () => {
    const store = new InMemorySessionStore();
    // Should not throw
    await expect(store.updateStatus(999n, 'paid')).resolves.toBeUndefined();
  });

  it('list returns all created sessions', async () => {
    const store = new InMemorySessionStore();
    for (let i = 1n; i <= 3n; i++) {
      await store.create({
        orderId: i,
        label: `Order ${i}`,
        asset: { code: 'XLM' },
        amount: '10.0',
        destination: MERCHANT,
        expiresAt: NOW + 300_000,
        status: 'pending',
        network: 'testnet',
      });
    }
    expect(await store.list()).toHaveLength(3);
  });

  it('clear removes all sessions', async () => {
    const store = new InMemorySessionStore();
    await store.create({
      orderId: 1n, label: 'X', asset: { code: 'XLM' }, amount: '1',
      destination: MERCHANT, expiresAt: NOW, status: 'pending', network: 'testnet',
    });
    store.clear();
    expect(await store.list()).toHaveLength(0);
  });
});

// ─── SessionManager.createSession ────────────────────────────────────────────

describe('SessionManager.createSession', () => {
  it('assigns orderId starting from 1n', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    expect(s.orderId).toBe(1n);
  });

  it('assigns incrementing orderIds', async () => {
    const { manager } = makeManager();
    const s1 = await createSession(manager);
    const s2 = await createSession(manager);
    const s3 = await createSession(manager);
    expect(s1.orderId).toBe(1n);
    expect(s2.orderId).toBe(2n);
    expect(s3.orderId).toBe(3n);
  });

  it('uses the orderId returned by the store nextOrderId()', async () => {
    // A store whose nextOrderId() starts at a high value: manager must use it
    const store = new InMemorySessionStore();
    // Advance the counter by pre-creating sessions so orderId counter reaches 100
    for (let i = 1n; i < 100n; i++) {
      await store.nextOrderId();
    }
    const manager = new SessionManager(store);
    const s = await createSession(manager);
    expect(s.orderId).toBe(100n);
  });

  it('sets status to pending', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    expect(s.status).toBe('pending');
  });

  it('uses a default label when none is provided', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    expect(s.label).toMatch(/Order #1/);
  });

  it('uses the provided label', async () => {
    const { manager } = makeManager();
    const s = await manager.createSession({
      asset: { code: 'XLM' },
      amount: '10.0',
      destination: MERCHANT,
      expiresAt: NOW + 300_000,
      network: 'testnet',
      label: 'Digital Comic Pack',
    });
    expect(s.label).toBe('Digital Comic Pack');
  });

  it('assigns a distinct 64-hex session token to each session', async () => {
    const { manager } = makeManager();
    const s1 = await createSession(manager);
    const s2 = await createSession(manager);

    expect(s1.sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(s2.sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(s1.sessionToken).not.toBe(s2.sessionToken);
  });

  it('persists the session token through the store', async () => {
    const { manager } = makeManager();
    const created = await createSession(manager);
    const fetched = await manager.getSession(created.orderId);
    expect(fetched!.sessionToken).toBe(created.sessionToken);
  });
});

// ─── SessionManager.getSession / listSessions ─────────────────────────────────

describe('SessionManager.getSession', () => {
  it('returns null for an unknown orderId', async () => {
    const { manager } = makeManager();
    expect(await manager.getSession(999n)).toBeNull();
  });

  it('returns the session after creation', async () => {
    const { manager } = makeManager();
    const created = await createSession(manager);
    const fetched = await manager.getSession(created.orderId);
    expect(fetched).toEqual(created);
  });
});

describe('SessionManager.listSessions', () => {
  it('returns empty array when no sessions', async () => {
    const { manager } = makeManager();
    expect(await manager.listSessions()).toEqual([]);
  });

  it('returns all created sessions', async () => {
    const { manager } = makeManager();
    await createSession(manager);
    await createSession(manager);
    expect(await manager.listSessions()).toHaveLength(2);
  });
});

// ─── SessionManager.markPaid ──────────────────────────────────────────────────

describe('SessionManager.markPaid', () => {
  it('transitions status to paid', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.markPaid(s.orderId, 'txhash123');
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('paid');
  });

  it('fires payment.confirmed webhook with correct txHash', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.markPaid(s.orderId, 'txhash123');

    expect(webhooks).toHaveLength(1);
    expect(webhooks[0].type).toBe('payment.confirmed');
    expect((webhooks[0] as { txHash: string }).txHash).toBe('txhash123');
  });

  it('fires webhook with the correct session data', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.markPaid(s.orderId, 'abc');

    const event = webhooks[0] as { session: typeof s };
    expect(event.session.orderId).toBe(s.orderId);
  });

  it('does not fire webhook for an unknown orderId', async () => {
    const { manager, webhooks } = makeManager();
    await manager.markPaid(999n, 'txhash');
    expect(webhooks).toHaveLength(0);
  });
});

// ─── SessionManager.markReviewRequired ───────────────────────────────────────

describe('SessionManager.markReviewRequired', () => {
  it('transitions status to wrong_asset for wrong_asset input', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.markReviewRequired(s.orderId, 'txhash', 'wrong asset', 'wrong_asset');
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('wrong_asset');
  });

  it('transitions status to underpayment for underpayment input', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.markReviewRequired(s.orderId, 'txhash', 'sent 50, expected 100', 'underpayment');
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('underpayment');
  });

  it('transitions status to review_required for review_required input', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.markReviewRequired(s.orderId, 'txhash', 'manual review needed', 'review_required');
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('review_required');
  });

  it('stores review_required for expired input (not expired status)', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.markReviewRequired(s.orderId, 'txhash', 'quote expired', 'expired');
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('review_required');
  });

  it('fires payment.underpayment webhook for underpayment status', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.markReviewRequired(s.orderId, 'txhash', 'sent 50, expected 100', 'underpayment');
    expect(webhooks[0].type).toBe('payment.underpayment');
  });

  it('fires payment.review_required webhook for other review statuses', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.markReviewRequired(s.orderId, 'txhash', 'wrong asset', 'wrong_asset');
    expect(webhooks[0].type).toBe('payment.review_required');
  });

  it('fires payment.review_required for expired status', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.markReviewRequired(s.orderId, 'txhash', 'quote expired', 'expired');
    expect(webhooks[0].type).toBe('payment.review_required');
  });

  it('includes the reason in the webhook event', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.markReviewRequired(s.orderId, 'txhash', 'underpaid by 10%', 'underpayment');
    expect((webhooks[0] as { reason: string }).reason).toBe('underpaid by 10%');
  });
});

// ─── SessionManager.markOverpaid ─────────────────────────────────────────────

describe('SessionManager.markOverpaid', () => {
  it('marks session as overpaid on overpayment', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.markOverpaid(s.orderId, 'txhash123', 'overpayment of 500000000 stroops', 500_000_000n);
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('overpaid');
  });

  it('fires payment.confirmed first, then payment.overpaid with the excess', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.markOverpaid(s.orderId, 'txhash123', 'overpayment of 500000000 stroops', 500_000_000n);

    expect(webhooks).toHaveLength(2);
    expect(webhooks[0].type).toBe('payment.confirmed');
    expect(webhooks[1].type).toBe('payment.overpaid');
    const overpaid = webhooks[1] as { txHash: string; reason: string; excessStroops: bigint };
    expect(overpaid.txHash).toBe('txhash123');
    expect(overpaid.reason).toBe('overpayment of 500000000 stroops');
    expect(overpaid.excessStroops).toBe(500_000_000n);
  });

  it('does not fire webhooks for an unknown orderId', async () => {
    const { manager, webhooks } = makeManager();
    await manager.markOverpaid(999n, 'txhash', 'overpayment', 1n);
    expect(webhooks).toHaveLength(0);
  });
});

// ─── Multiple webhook handlers ────────────────────────────────────────────────

describe('Multiple webhook handlers', () => {
  it('calls all registered handlers in order', async () => {
    const store = new InMemorySessionStore();
    const manager = new SessionManager(store);
    const order: number[] = [];

    manager.onWebhook(() => { order.push(1); });
    manager.onWebhook(() => { order.push(2); });
    manager.onWebhook(() => { order.push(3); });

    const s = await createSession(manager);
    await manager.markPaid(s.orderId, 'hash');

    expect(order).toEqual([1, 2, 3]);
  });

  it('awaits async handlers', async () => {
    const store = new InMemorySessionStore();
    const manager = new SessionManager(store);
    let resolved = false;

    manager.onWebhook(async () => {
      await new Promise((r) => setTimeout(r, 10));
      resolved = true;
    });

    const s = await createSession(manager);
    await manager.markPaid(s.orderId, 'hash');

    expect(resolved).toBe(true);
  });

  it('a rejecting first handler does not stop later handlers from receiving the event', async () => {
    const store = new InMemorySessionStore();
    const manager = new SessionManager(store);
    const received: number[] = [];

    manager.onWebhook(async () => { throw new Error('handler 0 failed'); });
    manager.onWebhook(() => { received.push(1); });
    manager.onWebhook(() => { received.push(2); });

    const s = await createSession(manager);
    // markPaid must resolve even though handler 0 throws
    await expect(manager.markPaid(s.orderId, 'hash')).resolves.toBeUndefined();
    expect(received).toEqual([1, 2]);
  });

  it('status write completes even when a webhook handler throws', async () => {
    const store = new InMemorySessionStore();
    const manager = new SessionManager(store);

    manager.onWebhook(async () => { throw new Error('handler failed'); });

    const s = await createSession(manager);
    await manager.markPaid(s.orderId, 'hash');

    // The status must have been persisted before the webhook was attempted
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('paid');
  });
});

// ─── SessionManager.updateStatus ─────────────────────────────────────────────

describe('SessionManager.updateStatus', () => {
  it('transitions to submitting', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.updateStatus(s.orderId, 'submitting');
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('submitting');
  });

  it('rolls back from submitting to pending', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.updateStatus(s.orderId, 'submitting');
    await manager.updateStatus(s.orderId, 'pending');
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('pending');
  });

  it('updateStatus transitions submitting to expired', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    // Transition to submitting first (mimics a user submitting a tx)
    await manager.updateStatus(s.orderId, 'submitting');
    // Sweep logic: transition to expired because expiresAt has passed
    await manager.updateStatus(s.orderId, 'expired');
    const updated = await manager.getSession(s.orderId);
    expect(updated!.status).toBe('expired');
  });
});

// ─── InMemorySessionStore.transitionStatus ────────────────────────────────────

describe('InMemorySessionStore.transitionStatus', () => {
  it('applies the transition and returns true when current status is in expectedFrom', async () => {
    const store = new InMemorySessionStore();
    await store.create({
      orderId: 1n, label: 'T', asset: { code: 'XLM' }, amount: '1',
      destination: MERCHANT, expiresAt: NOW + 300_000, status: 'pending', network: 'testnet',
    });
    const result = await store.transitionStatus(1n, ['pending'], 'submitting');
    expect(result).toBe(true);
    expect((await store.get(1n))!.status).toBe('submitting');
  });

  it('returns false and makes no change when current status is not in expectedFrom', async () => {
    const store = new InMemorySessionStore();
    await store.create({
      orderId: 1n, label: 'T', asset: { code: 'XLM' }, amount: '1',
      destination: MERCHANT, expiresAt: NOW + 300_000, status: 'paid', network: 'testnet',
    });
    const result = await store.transitionStatus(1n, ['pending', 'submitting'], 'expired');
    expect(result).toBe(false);
    expect((await store.get(1n))!.status).toBe('paid');
  });

  it('accepts multiple expectedFrom values', async () => {
    const store = new InMemorySessionStore();
    await store.create({
      orderId: 1n, label: 'T', asset: { code: 'XLM' }, amount: '1',
      destination: MERCHANT, expiresAt: NOW + 300_000, status: 'submitting', network: 'testnet',
    });
    const result = await store.transitionStatus(1n, ['pending', 'submitting'], 'expired');
    expect(result).toBe(true);
    expect((await store.get(1n))!.status).toBe('expired');
  });

  it('returns false for an unknown orderId', async () => {
    const store = new InMemorySessionStore();
    expect(await store.transitionStatus(999n, ['pending'], 'expired')).toBe(false);
  });
});

// ─── SessionManager.transitionStatus ─────────────────────────────────────────

describe('SessionManager.transitionStatus', () => {
  it('delegates to the store and returns true on success', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    const result = await manager.transitionStatus(s.orderId, ['pending'], 'submitting');
    expect(result).toBe(true);
    expect((await manager.getSession(s.orderId))!.status).toBe('submitting');
  });

  it('returns false and does not change status when guard fails', async () => {
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.markPaid(s.orderId, 'txh');
    // Try to roll back a paid session to pending — must be rejected
    const result = await manager.transitionStatus(s.orderId, ['submitting'], 'pending');
    expect(result).toBe(false);
    expect((await manager.getSession(s.orderId))!.status).toBe('paid');
  });

  it('submit rollback does not overwrite a paid session', async () => {
    // Simulates: submit times out after the tx lands. The Horizon listener
    // has already called markPaid; the rollback must not reopen the session.
    const { manager } = makeManager();
    const s = await createSession(manager);
    await manager.updateStatus(s.orderId, 'submitting');
    // Horizon listener wins the race
    await manager.markPaid(s.orderId, 'txh');
    // Rollback from the submit error — must not change 'paid' back to 'pending'
    const rolled = await manager.transitionStatus(s.orderId, ['submitting'], 'pending');
    expect(rolled).toBe(false);
    expect((await manager.getSession(s.orderId))!.status).toBe('paid');
  });

  it('sweep does not overwrite a session paid after the snapshot', async () => {
    // Simulates: sweep snapshots 'pending', then the Horizon listener marks
    // it 'paid' before the sweep's updateStatus fires. transitionStatus must
    // leave the status as 'paid'.
    const { manager } = makeManager();
    const s = await createSession(manager);
    // Horizon listener marks it paid between snapshot and sweep write
    await manager.markPaid(s.orderId, 'txh');
    // Sweep tries to expire it — must fail
    const swept = await manager.transitionStatus(s.orderId, ['pending', 'submitting'], 'expired');
    expect(swept).toBe(false);
    expect((await manager.getSession(s.orderId))!.status).toBe('paid');
  });
});

// ─── SessionManager.markExpired ───────────────────────────────────────────────

describe('SessionManager.markExpired', () => {
  it('transitions a pending session to expired and fires quote.expired', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    const result = await manager.markExpired(s.orderId);
    expect(result).toBe(true);
    expect((await manager.getSession(s.orderId))!.status).toBe('expired');
    expect(webhooks).toHaveLength(1);
    expect(webhooks[0].type).toBe('quote.expired');
    expect((webhooks[0] as { type: 'quote.expired'; session: typeof s }).session.orderId).toBe(s.orderId);
  });

  it('transitions a submitting session to expired and fires quote.expired', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.updateStatus(s.orderId, 'submitting');
    const result = await manager.markExpired(s.orderId);
    expect(result).toBe(true);
    expect((await manager.getSession(s.orderId))!.status).toBe('expired');
    expect(webhooks).toHaveLength(1);
    expect(webhooks[0].type).toBe('quote.expired');
  });

  it('returns false and fires no webhook for a paid session', async () => {
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);
    await manager.markPaid(s.orderId, 'txhash');
    webhooks.length = 0; // clear the payment.confirmed event
    const result = await manager.markExpired(s.orderId);
    expect(result).toBe(false);
    expect((await manager.getSession(s.orderId))!.status).toBe('paid');
    expect(webhooks).toHaveLength(0);
  });

  it('fires quote.expired exactly once when sweep and GET race on the same session', async () => {
    // Both the GET path and the sweep call markExpired concurrently.
    // Only one of them wins the transitionStatus atomic guard.
    const { manager, webhooks } = makeManager();
    const s = await createSession(manager);

    // Simulate two concurrent calls
    const [r1, r2] = await Promise.all([
      manager.markExpired(s.orderId),
      manager.markExpired(s.orderId),
    ]);

    // Exactly one must succeed
    const successes = [r1, r2].filter(Boolean);
    expect(successes).toHaveLength(1);

    // Status is expired
    expect((await manager.getSession(s.orderId))!.status).toBe('expired');

    // quote.expired fires exactly once
    const expiredEvents = webhooks.filter((e) => e.type === 'quote.expired');
    expect(expiredEvents).toHaveLength(1);
  });

  it('round-trip: createHttpWebhookHandler delivers quote.expired with a valid signature', async () => {
    // Verifies that a real HttpWebhookHandler wired to markExpired gets a
    // correctly signed payload (acceptance criterion from issue #164).
    const { createHttpWebhookHandler, computeSignature } = await import('../http-webhook-handler');

    const SECRET = 'test-secret-round-trip';
    const receivedBodies: { body: string; sig: string }[] = [];

    const fakeFetch = jest.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      receivedBodies.push({
        body: init.body as string,
        sig: (init.headers as Record<string, string>)['X-StellarFlow-Signature'],
      });
      return { ok: true, status: 200, statusText: 'OK' } as unknown as Response;
    });

    const manager2 = new SessionManager(new InMemorySessionStore());
    manager2.onWebhook(
      createHttpWebhookHandler({ url: 'https://example.com/wh', secret: SECRET, fetchImpl: fakeFetch }),
    );

    const s = await manager2.createSession({
      asset: { code: 'XLM' },
      amount: '10.0',
      destination: MERCHANT,
      expiresAt: Date.now() - 1,
      network: 'testnet',
    });

    await manager2.markExpired(s.orderId);

    expect(receivedBodies).toHaveLength(1);
    const { body, sig } = receivedBodies[0];
    const expectedSig = `sha256=${computeSignature(SECRET, body)}`;
    expect(sig).toBe(expectedSig);
    const parsed = JSON.parse(body) as { type: string };
    expect(parsed.type).toBe('quote.expired');
  });
});
