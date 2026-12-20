/**
 * payment-processor.test.ts
 *
 * Integration tests for the full payment processing pipeline:
 * PaymentEvent → PaymentProcessor → SessionManager → webhooks
 */

import { PaymentProcessor } from '../payment-processor';
import { SessionManager, InMemorySessionStore } from '../session-manager';
import type { WebhookEvent } from '../session-manager';
import type { PaymentEvent } from '@stellarflow/core';
import { InMemoryIdempotencyStore } from '@stellarflow/core';

const MERCHANT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const CUSTOMER = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN';
const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const NOW = Date.now();

async function makeSetup() {
  const store = new InMemorySessionStore();
  const idempotencyStore = new InMemoryIdempotencyStore();
  const manager = new SessionManager(store);
  const processor = new PaymentProcessor(manager, { idempotencyStore });

  const webhookEvents: WebhookEvent[] = [];
  manager.onWebhook((e) => { webhookEvents.push(e); });

  const session = await manager.createSession({
    asset: { code: 'XLM' },
    amount: '100.0000000',
    destination: MERCHANT,
    expiresAt: NOW + 300_000,
    network: 'testnet',
    label: 'Order #1',
  });

  return { store, idempotencyStore, manager, processor, webhookEvents, session };
}

function makeEvent(overrides: Partial<PaymentEvent> = {}): PaymentEvent {
  return {
    txHash: 'testhash001',
    from: CUSTOMER,
    to: MERCHANT,
    amount: '100.0000000',
    asset: { code: 'XLM' },
    memo: { type: 'id', value: 1n }, // orderId 1n (first created)
    createdAt: Math.floor(NOW / 1000),
    ...overrides,
  };
}

describe('PaymentProcessor — end-to-end flow', () => {
  it('marks session as paid on valid payment', async () => {
    const { processor, manager, session } = await makeSetup();
    await processor.process(makeEvent());

    const updated = await manager.getSession(session.orderId);
    expect(updated!.status).toBe('paid');
  });

  it('fires payment.confirmed webhook on success', async () => {
    const { processor, webhookEvents } = await makeSetup();
    await processor.process(makeEvent());

    expect(webhookEvents).toHaveLength(1);
    expect(webhookEvents[0].type).toBe('payment.confirmed');
    expect((webhookEvents[0] as { txHash: string }).txHash).toBe('testhash001');
  });

  it('does not double-confirm on duplicate txHash', async () => {
    const { processor, manager, webhookEvents } = await makeSetup();
    await processor.process(makeEvent());
    await processor.process(makeEvent()); // duplicate

    expect(webhookEvents).toHaveLength(1); // only one webhook fired
    const session = await manager.getSession(1n);
    expect(session!.status).toBe('paid');
  });

  it('ignores events with non-MEMO_ID memo', async () => {
    const { processor, manager } = await makeSetup();
    await processor.process(makeEvent({ memo: { type: 'none' } }));

    const session = await manager.getSession(1n);
    expect(session!.status).toBe('pending');
  });

  it('ignores events with no matching session', async () => {
    const { processor, manager } = await makeSetup();
    // orderId 999 doesn't exist
    await processor.process(makeEvent({ memo: { type: 'id', value: 999n } }));

    const session = await manager.getSession(1n);
    expect(session!.status).toBe('pending');
  });

  it('flags underpayment and fires review webhook', async () => {
    const { processor, manager, webhookEvents } = await makeSetup();
    await processor.process(makeEvent({ amount: '50.0000000' }));

    const session = await manager.getSession(1n);
    expect(session!.status).toBe('underpayment');
    expect(webhookEvents[0].type).toBe('payment.underpayment');
  });

  it('marks session as overpaid on overpayment and fires both webhooks in order', async () => {
    const { processor, manager, webhookEvents } = await makeSetup();
    await processor.process(makeEvent({ amount: '150.0000000' })); // 50 XLM over

    const session = await manager.getSession(1n);
    expect(session!.status).toBe('overpaid');

    expect(webhookEvents).toHaveLength(2);
    expect(webhookEvents[0].type).toBe('payment.confirmed');
    expect(webhookEvents[1].type).toBe('payment.overpaid');
    const overpaid = webhookEvents[1] as { excessStroops: bigint };
    expect(overpaid.excessStroops).toBe(500_000_000n);
  });

  it('fires a review webhook for a second (different txHash) payment on an already-overpaid session, status stays overpaid', async () => {
    const { processor, manager, webhookEvents } = await makeSetup();
    await processor.process(makeEvent({ amount: '150.0000000' })); // marks overpaid (2 webhooks: confirmed + overpaid)
    await processor.process(makeEvent({ txHash: 'different_hash', amount: '150.0000000' }));

    // 3 total: payment.confirmed, payment.overpaid, then payment.review_required for the second tx
    expect(webhookEvents).toHaveLength(3);
    expect(webhookEvents[2].type).toBe('payment.review_required');
    const session = await manager.getSession(1n);
    expect(session!.status).toBe('overpaid'); // not changed
  });

  it('flags wrong asset and fires review webhook', async () => {
    const { processor, manager, webhookEvents } = await makeSetup();
    await processor.process(
      makeEvent({ asset: { code: 'USDC', issuer: USDC_ISSUER } }),
    );

    const session = await manager.getSession(1n);
    expect(session!.status).toBe('review_required');
    expect(webhookEvents[0].type).toBe('payment.review_required');
  });

  it('fires a review webhook for a second (different txHash) payment on an already-paid session', async () => {
    const { processor, manager, webhookEvents } = await makeSetup();
    await processor.process(makeEvent());
    // Session is now 'paid'. A second different txHash arrives.
    await processor.process(makeEvent({ txHash: 'different_hash' }));

    // Two webhook events: payment.confirmed for the first, payment.review_required for the second
    expect(webhookEvents).toHaveLength(2);
    expect(webhookEvents[0].type).toBe('payment.confirmed');
    expect(webhookEvents[1].type).toBe('payment.review_required');
    const session = await manager.getSession(1n);
    expect(session!.status).toBe('paid'); // not changed
  });

  it('confirms payment on a submitting session (in-browser path)', async () => {
    // 'submitting' is set by POST /submit before Horizon call.
    // The SSE listener fires after on-chain confirmation — processor must
    // still match and mark the session paid.
    const { store, processor, manager, webhookEvents } = await makeSetup();
    await store.updateStatus(1n, 'submitting');

    await processor.process(makeEvent());

    const session = await manager.getSession(1n);
    expect(session!.status).toBe('paid');
    expect(webhookEvents[0].type).toBe('payment.confirmed');
  });

  it('does not re-process a submitting session with a duplicate txHash', async () => {
    const { store, processor, manager, webhookEvents } = await makeSetup();
    await store.updateStatus(1n, 'submitting');

    await processor.process(makeEvent());          // first — marks paid
    await processor.process(makeEvent());          // duplicate txHash

    expect(webhookEvents).toHaveLength(1);
    const session = await manager.getSession(1n);
    expect(session!.status).toBe('paid');
  });
});

describe('SessionManager', () => {
  it('assigns incrementing orderIds', async () => {
    const store = new InMemorySessionStore();
    const manager = new SessionManager(store);

    const s1 = await manager.createSession({
      asset: { code: 'XLM' },
      amount: '10.0',
      destination: MERCHANT,
      expiresAt: NOW + 300_000,
      network: 'testnet',
    });
    const s2 = await manager.createSession({
      asset: { code: 'XLM' },
      amount: '20.0',
      destination: MERCHANT,
      expiresAt: NOW + 300_000,
      network: 'testnet',
    });

    expect(s1.orderId).toBe(1n);
    expect(s2.orderId).toBe(2n);
  });

  it('listSessions returns all created sessions', async () => {
    const store = new InMemorySessionStore();
    const manager = new SessionManager(store);

    await manager.createSession({ asset: { code: 'XLM' }, amount: '10.0', destination: MERCHANT, expiresAt: NOW + 300_000, network: 'testnet' });
    await manager.createSession({ asset: { code: 'XLM' }, amount: '20.0', destination: MERCHANT, expiresAt: NOW + 300_000, network: 'testnet' });

    const sessions = await manager.listSessions();
    expect(sessions).toHaveLength(2);
  });
});

describe('PaymentProcessor — expired session late-payment surfacing', () => {
  it('a matched payment on an expired session fires a review webhook but keeps status expired', async () => {
    const store = new InMemorySessionStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const manager = new SessionManager(store);
    const processor = new PaymentProcessor(manager, { idempotencyStore });

    const webhookEvents: WebhookEvent[] = [];
    manager.onWebhook((e) => { webhookEvents.push(e); });

    // Create an expired session
    const session = await manager.createSession({
      asset: { code: 'XLM' },
      amount: '100.0000000',
      destination: MERCHANT,
      expiresAt: NOW - 10_000, // already expired
      network: 'testnet',
      label: 'Expired Order',
    });
    await store.updateStatus(session.orderId, 'expired');

    // Send a correct payment
    await processor.process(makeEvent({ memo: { type: 'id', value: session.orderId } }));

    // Status must remain expired
    const updated = await manager.getSession(session.orderId);
    expect(updated!.status).toBe('expired');

    // A review webhook must have been fired
    expect(webhookEvents).toHaveLength(1);
    expect(webhookEvents[0].type).toBe('payment.review_required');
  });

  it('a wrong-asset late payment on an expired session fires a review webhook', async () => {
    const store = new InMemorySessionStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const manager = new SessionManager(store);
    const processor = new PaymentProcessor(manager, { idempotencyStore });

    const webhookEvents: WebhookEvent[] = [];
    manager.onWebhook((e) => { webhookEvents.push(e); });

    const session = await manager.createSession({
      asset: { code: 'XLM' },
      amount: '100.0000000',
      destination: MERCHANT,
      expiresAt: NOW - 10_000,
      network: 'testnet',
    });
    await store.updateStatus(session.orderId, 'expired');

    await processor.process(makeEvent({
      memo: { type: 'id', value: session.orderId },
      asset: { code: 'USDC', issuer: USDC_ISSUER },
    }));

    const updated = await manager.getSession(session.orderId);
    expect(updated!.status).toBe('expired');

    expect(webhookEvents).toHaveLength(1);
    expect(webhookEvents[0].type).toBe('payment.review_required');
  });

  it('a duplicate late payment on an expired session does not fire a second webhook', async () => {
    const store = new InMemorySessionStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const manager = new SessionManager(store);
    const processor = new PaymentProcessor(manager, { idempotencyStore });

    const webhookEvents: WebhookEvent[] = [];
    manager.onWebhook((e) => { webhookEvents.push(e); });

    const session = await manager.createSession({
      asset: { code: 'XLM' },
      amount: '100.0000000',
      destination: MERCHANT,
      expiresAt: NOW - 10_000,
      network: 'testnet',
    });
    await store.updateStatus(session.orderId, 'expired');

    const event = makeEvent({ memo: { type: 'id', value: session.orderId } });
    await processor.process(event);
    await processor.process(event); // duplicate: same txHash

    expect(webhookEvents).toHaveLength(1);
  });
});

describe('PaymentProcessor — additional payments for already-terminal sessions (#159)', () => {
  async function makeTerminalSetup(terminalStatus: 'paid' | 'overpaid' | 'underpayment' | 'wrong_asset' | 'review_required') {
    const store = new InMemorySessionStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const manager = new SessionManager(store);
    const processor = new PaymentProcessor(manager, { idempotencyStore });

    const webhookEvents: WebhookEvent[] = [];
    manager.onWebhook((e) => { webhookEvents.push(e); });

    const session = await manager.createSession({
      asset: { code: 'XLM' },
      amount: '100.0000000',
      destination: MERCHANT,
      expiresAt: NOW + 300_000,
      network: 'testnet',
      label: 'Order',
    });
    // Manually set the terminal status (bypass normal processor flow)
    await store.updateStatus(session.orderId, terminalStatus);

    return { store, idempotencyStore, manager, processor, webhookEvents, session };
  }

  it('a second matching payment (new txHash) for a paid session fires exactly one review webhook and leaves the status paid', async () => {
    const { processor, manager, webhookEvents, session } = await makeTerminalSetup('paid');

    await processor.process(makeEvent({
      txHash: 'second_payment_hash',
      memo: { type: 'id', value: session.orderId },
    }));

    const updated = await manager.getSession(session.orderId);
    expect(updated!.status).toBe('paid'); // unchanged
    expect(webhookEvents).toHaveLength(1);
    expect(webhookEvents[0].type).toBe('payment.review_required');
  });

  it('a top-up for an underpayment session fires a review webhook and leaves the status underpayment', async () => {
    const { processor, manager, webhookEvents, session } = await makeTerminalSetup('underpayment');

    await processor.process(makeEvent({
      txHash: 'topup_hash',
      memo: { type: 'id', value: session.orderId },
    }));

    const updated = await manager.getSession(session.orderId);
    expect(updated!.status).toBe('underpayment'); // unchanged
    expect(webhookEvents).toHaveLength(1);
    expect(webhookEvents[0].type).toBe('payment.review_required');
  });

  it('a replayed txHash for a paid session fires nothing (idempotency)', async () => {
    const store = new InMemorySessionStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const manager = new SessionManager(store);
    const processor = new PaymentProcessor(manager, { idempotencyStore });

    const webhookEvents: WebhookEvent[] = [];
    manager.onWebhook((e) => { webhookEvents.push(e); });

    // First, process the original payment to register the txHash in the idempotency store
    const session = await manager.createSession({
      asset: { code: 'XLM' },
      amount: '100.0000000',
      destination: MERCHANT,
      expiresAt: NOW + 300_000,
      network: 'testnet',
    });
    await processor.process(makeEvent({ memo: { type: 'id', value: session.orderId } }));
    // Session is now paid, webhookEvents has 1 entry (payment.confirmed)
    expect(webhookEvents).toHaveLength(1);

    // Replay the exact same txHash
    await processor.process(makeEvent({ memo: { type: 'id', value: session.orderId } }));

    // No additional webhook should fire
    expect(webhookEvents).toHaveLength(1);
    const updated = await manager.getSession(session.orderId);
    expect(updated!.status).toBe('paid');
  });

  it('a payment with a different memo (wrong session) produces nothing', async () => {
    const { processor, webhookEvents } = await makeTerminalSetup('paid');

    await processor.process(makeEvent({
      txHash: 'unrelated_hash',
      memo: { type: 'id', value: 9999n }, // no session with this orderId
    }));

    expect(webhookEvents).toHaveLength(0);
  });

  it('additional payment for a wrong_asset session fires review webhook and leaves status unchanged', async () => {
    const { processor, manager, webhookEvents, session } = await makeTerminalSetup('wrong_asset');

    await processor.process(makeEvent({
      txHash: 'extra_hash',
      memo: { type: 'id', value: session.orderId },
    }));

    const updated = await manager.getSession(session.orderId);
    expect(updated!.status).toBe('wrong_asset'); // unchanged
    expect(webhookEvents).toHaveLength(1);
    expect(webhookEvents[0].type).toBe('payment.review_required');
  });

  it('additional payment for a review_required session fires review webhook and leaves status unchanged', async () => {
    const { processor, manager, webhookEvents, session } = await makeTerminalSetup('review_required');

    await processor.process(makeEvent({
      txHash: 'extra_review_hash',
      memo: { type: 'id', value: session.orderId },
    }));

    const updated = await manager.getSession(session.orderId);
    expect(updated!.status).toBe('review_required'); // unchanged
    expect(webhookEvents).toHaveLength(1);
    expect(webhookEvents[0].type).toBe('payment.review_required');
  });
});
