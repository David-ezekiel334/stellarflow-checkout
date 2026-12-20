/**
 * horizon-listener.test.ts
 *
 * Tests for the Horizon record parser (pure unit tests, no network calls),
 * CursorStore implementations, and HorizonPaymentListener behaviour
 * (transaction-fetch retry, cursor ordering, reconnect backoff reset,
 * and old-stream cleanup).
 *
 * @stellar/stellar-sdk naming:
 *   'payment'                  → standard payment
 *   'path_payment'             → path payment strict receive (legacy name in SDK)
 *   'path_payment_strict_send' → path payment strict send
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseHorizonRecord,
  InMemoryCursorStore,
  FileCursorStore,
  HorizonPaymentListener,
} from '../horizon-listener';
import type { Horizon } from '@stellar/stellar-sdk';

const MERCHANT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const CUSTOMER = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN';
const THIRD_PARTY = 'GD6WNNTW664WH7FXC5HUMVLDX4TEVB2WKUFOA53ZZDMAUPMLM2DEAMW';
const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const TX_HASH = 'deadbeefdeadbeef1234567890abcdef1234567890abcdef1234567890abcdef';

function makePaymentRecord(
  overrides: Partial<Record<string, unknown>> = {},
): Horizon.ServerApi.OperationRecord {
  return {
    type: 'payment',
    id: '12345',
    paging_token: '12345',
    transaction_hash: TX_HASH,
    created_at: '2024-01-01T00:00:00Z',
    from: CUSTOMER,
    to: MERCHANT,
    amount: '100.0000000',
    asset_type: 'native',
    ...overrides,
  } as unknown as Horizon.ServerApi.OperationRecord;
}

/**
 * Builds a minimal create_claimable_balance record following the real
 * Horizon operation record shape (documented at
 * https://developers.stellar.org/docs/data/horizon/api-reference/resources/operations/object/claimable-balance).
 */
function makeClaimableBalanceRecord(
  overrides: Partial<Record<string, unknown>> = {},
): Horizon.ServerApi.OperationRecord {
  return {
    type: 'create_claimable_balance',
    id: '99999',
    paging_token: '99999',
    transaction_hash: TX_HASH,
    created_at: '2024-01-01T00:00:00Z',
    sponsor: CUSTOMER,
    asset: 'native',
    amount: '50.0000000',
    claimants: [{ destination: MERCHANT, predicate: {} }],
    ...overrides,
  } as unknown as Horizon.ServerApi.OperationRecord;
}

// ─── parseHorizonRecord ───────────────────────────────────────────────────────

describe('parseHorizonRecord', () => {
  it('parses a native XLM payment', () => {
    const record = makePaymentRecord();
    const event = parseHorizonRecord(record, 'id', '42', '2024-01-01T00:00:00Z');

    expect(event).not.toBeNull();
    expect(event!.asset).toEqual({ code: 'XLM' });
    expect(event!.amount).toBe('100.0000000');
    expect(event!.from).toBe(CUSTOMER);
    expect(event!.to).toBe(MERCHANT);
    expect(event!.txHash).toBe(TX_HASH);
  });

  it('parses MEMO_ID correctly', () => {
    const record = makePaymentRecord();
    const event = parseHorizonRecord(record, 'id', '42');

    expect(event!.memo).toEqual({ type: 'id', value: 42n });
  });

  it('parses MEMO_HASH correctly', () => {
    const record = makePaymentRecord();
    const event = parseHorizonRecord(record, 'hash', 'abc123');

    expect(event!.memo).toEqual({ type: 'hash', value: 'abc123' });
  });

  it('sets memo to none when no memo provided', () => {
    const record = makePaymentRecord();
    const event = parseHorizonRecord(record);

    expect(event!.memo).toEqual({ type: 'none' });
  });

  it('parses USDC credit payment', () => {
    const record = makePaymentRecord({
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: USDC_ISSUER,
    });
    const event = parseHorizonRecord(record, 'id', '42');

    expect(event!.asset).toEqual({ code: 'USDC', issuer: USDC_ISSUER });
  });

  it('returns null for non-payment operation types', () => {
    const record = makePaymentRecord({ type: 'create_account' });
    expect(parseHorizonRecord(record)).toBeNull();
  });

  it('returns null for account_merge operations', () => {
    const record = makePaymentRecord({ type: 'account_merge' });
    expect(parseHorizonRecord(record)).toBeNull();
  });

  it('returns null for manage_sell_offer operations', () => {
    const record = makePaymentRecord({ type: 'manage_sell_offer' });
    expect(parseHorizonRecord(record)).toBeNull();
  });

  it('handles invalid memo value gracefully', () => {
    const record = makePaymentRecord();
    // 'not_a_number' cannot be parsed as BigInt
    const event = parseHorizonRecord(record, 'id', 'not_a_number');

    expect(event!.memo).toEqual({ type: 'none' });
  });

  it('parses path_payment (strict receive) operation', () => {
    // In @stellar/stellar-sdk, PathPaymentOperationRecord has type 'path_payment_strict_receive'
    const record = {
      type: 'path_payment_strict_receive',
      id: '12345',
      paging_token: '12345',
      transaction_hash: TX_HASH,
      created_at: '2024-01-01T00:00:00Z',
      from: CUSTOMER,
      to: MERCHANT,
      amount: '50.0000000',
      asset_type: 'native',
    } as unknown as Horizon.ServerApi.OperationRecord;

    const event = parseHorizonRecord(record, 'id', '42');
    expect(event).not.toBeNull();
    expect(event!.amount).toBe('50.0000000');
    expect(event!.asset).toEqual({ code: 'XLM' });
  });

  it('parses path_payment_strict_send operation using amount (destination amount)', () => {
    // In @stellar/stellar-sdk, PathPaymentStrictSendOperationRecord has:
    //   amount = what destination receives (not source_amount)
    //   asset_type/code/issuer = destination asset
    const record = {
      type: 'path_payment_strict_send',
      id: '12345',
      paging_token: '12345',
      transaction_hash: TX_HASH,
      created_at: '2024-01-01T00:00:00Z',
      from: CUSTOMER,
      to: MERCHANT,
      source_amount: '100.0000000', // what was sent (different asset)
      amount: '49.5000000',         // what destination receives
      asset_type: 'native',
    } as unknown as Horizon.ServerApi.OperationRecord;

    const event = parseHorizonRecord(record, 'id', '42');
    expect(event).not.toBeNull();
    // Should use `amount` (destination received), not source_amount
    expect(event!.amount).toBe('49.5000000');
  });

  it('converts createdAt to UNIX seconds', () => {
    const record = makePaymentRecord();
    const event = parseHorizonRecord(record, undefined, undefined, '2024-01-01T00:00:00Z');
    expect(event!.createdAt).toBe(1704067200);
  });

  // ─── create_claimable_balance ───────────────────────────────────────────────

  it('parses a create_claimable_balance record with native asset when merchant is a claimant', () => {
    const record = makeClaimableBalanceRecord();
    const event = parseHorizonRecord(record, 'id', '7', '2024-01-01T00:00:00Z', MERCHANT);

    expect(event).not.toBeNull();
    expect(event!.asset).toEqual({ code: 'XLM' });
    expect(event!.amount).toBe('50.0000000');
    expect(event!.to).toBe(MERCHANT);
    expect(event!.from).toBe(CUSTOMER);
    expect(event!.txHash).toBe(TX_HASH);
    expect(event!.memo).toEqual({ type: 'id', value: 7n });
  });

  it('parses a create_claimable_balance record with credit_alphanum4 asset (combined asset string)', () => {
    const record = makeClaimableBalanceRecord({
      asset: `USDC:${USDC_ISSUER}`,
      amount: '25.0000000',
    });
    const event = parseHorizonRecord(record, 'id', '8', undefined, MERCHANT);

    expect(event).not.toBeNull();
    expect(event!.asset).toEqual({ code: 'USDC', issuer: USDC_ISSUER });
    expect(event!.amount).toBe('25.0000000');
    expect(event!.to).toBe(MERCHANT);
  });

  it('parses a create_claimable_balance record with credit_alphanum4 asset (separate asset fields)', () => {
    const record = makeClaimableBalanceRecord({
      asset: undefined,
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: USDC_ISSUER,
      amount: '30.0000000',
    });
    const event = parseHorizonRecord(record, undefined, undefined, undefined, MERCHANT);

    expect(event).not.toBeNull();
    expect(event!.asset).toEqual({ code: 'USDC', issuer: USDC_ISSUER });
    expect(event!.amount).toBe('30.0000000');
  });

  it('returns null for create_claimable_balance when merchant is NOT a claimant', () => {
    const record = makeClaimableBalanceRecord({
      claimants: [{ destination: THIRD_PARTY, predicate: {} }],
    });
    const event = parseHorizonRecord(record, 'id', '7', undefined, MERCHANT);

    expect(event).toBeNull();
  });

  it('returns null for create_claimable_balance when no merchantAddress is provided', () => {
    const record = makeClaimableBalanceRecord();
    // Called without merchantAddress argument (old call-site compatibility)
    const event = parseHorizonRecord(record, 'id', '7');

    expect(event).toBeNull();
  });

  it('returns null for create_claimable_balance when merchant is not in a multi-claimant list', () => {
    const record = makeClaimableBalanceRecord({
      claimants: [
        { destination: THIRD_PARTY, predicate: {} },
        { destination: CUSTOMER, predicate: {} },
      ],
    });
    const event = parseHorizonRecord(record, 'id', '7', undefined, MERCHANT);

    expect(event).toBeNull();
  });

  it('produces a PaymentEvent when merchant is one of multiple claimants', () => {
    const record = makeClaimableBalanceRecord({
      claimants: [
        { destination: THIRD_PARTY, predicate: {} },
        { destination: MERCHANT, predicate: {} },
      ],
    });
    const event = parseHorizonRecord(record, undefined, undefined, undefined, MERCHANT);

    expect(event).not.toBeNull();
    expect(event!.to).toBe(MERCHANT);
  });

  it('sets from to empty string for create_claimable_balance records with no sponsor', () => {
    const record = makeClaimableBalanceRecord({ sponsor: undefined });
    const event = parseHorizonRecord(record, undefined, undefined, undefined, MERCHANT);

    expect(event).not.toBeNull();
    expect(event!.from).toBe('');
  });

  it('sets txHash to empty string for create_claimable_balance records with no transaction_hash', () => {
    const record = makeClaimableBalanceRecord({ transaction_hash: undefined });
    const event = parseHorizonRecord(record, undefined, undefined, undefined, MERCHANT);

    expect(event).not.toBeNull();
    expect(event!.txHash).toBe('');
  });
});

// ─── InMemoryCursorStore ──────────────────────────────────────────────────────

describe('InMemoryCursorStore', () => {
  it('returns null before any cursor has been saved', async () => {
    const store = new InMemoryCursorStore();
    expect(await store.load()).toBeNull();
  });

  it('returns the saved cursor after save()', async () => {
    const store = new InMemoryCursorStore();
    await store.save('12345678901234567');
    expect(await store.load()).toBe('12345678901234567');
  });

  it('overwrites the cursor on a second save()', async () => {
    const store = new InMemoryCursorStore();
    await store.save('111');
    await store.save('999');
    expect(await store.load()).toBe('999');
  });

  it('each instance has independent state', async () => {
    const a = new InMemoryCursorStore();
    const b = new InMemoryCursorStore();
    await a.save('aaa');
    expect(await b.load()).toBeNull();
  });
});

// ─── FileCursorStore ──────────────────────────────────────────────────────────

describe('FileCursorStore', () => {
  let tmpDir: string;
  let cursorFile: string;
  let atomicFile: string | null = null;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellarflow-test-'));
    cursorFile = path.join(tmpDir, 'cursor.txt');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  afterEach(() => {
    if (atomicFile) {
      try { fs.unlinkSync(atomicFile); } catch { /* already gone */ }
      atomicFile = null;
    }
  });

  it('returns null when the cursor file does not exist yet', async () => {
    const store = new FileCursorStore(cursorFile);
    expect(await store.load()).toBeNull();
  });

  it('saves and restores a cursor across store instances', async () => {
    // Simulates a restart: write with one instance, read with another
    const writer = new FileCursorStore(cursorFile);
    await writer.save('12345678901234567');

    const reader = new FileCursorStore(cursorFile);
    expect(await reader.load()).toBe('12345678901234567');
  });

  it('overwrites the cursor on a second save()', async () => {
    const store = new FileCursorStore(cursorFile);
    await store.save('111');
    await store.save('999');
    expect(await store.load()).toBe('999');
  });

  it('trims whitespace when loading', async () => {
    // Simulate a file written with a trailing newline
    fs.writeFileSync(cursorFile, '12345\n', 'utf8');
    const store = new FileCursorStore(cursorFile);
    expect(await store.load()).toBe('12345');
  });

  it('returns null for a file containing only whitespace', async () => {
    fs.writeFileSync(cursorFile, '   \n', 'utf8');
    const store = new FileCursorStore(cursorFile);
    expect(await store.load()).toBeNull();
  });

  it('resolves relative paths correctly', async () => {
    // FileCursorStore should resolve the path from cwd, not throw
    const relativePath = path.relative(process.cwd(), cursorFile);
    const store = new FileCursorStore(relativePath);
    await store.save('abc');
    expect(await store.load()).toBe('abc');
  });

  it('FileCursorStore: save writes atomically readable content', async () => {
    atomicFile = path.join(os.tmpdir(), 'sf-atomic-' + Date.now() + '.txt');
    const store = new FileCursorStore(atomicFile);
    await store.save('pt-atomic-99');
    const content = fs.readFileSync(atomicFile, 'utf8');
    expect(content).toBe('pt-atomic-99');
  });

  it('FileCursorStore: load after save with large cursor token round-trips correctly', async () => {
    const largeCursor = 'x'.repeat(50);
    const store = new FileCursorStore(cursorFile);
    await store.save(largeCursor);
    expect(await store.load()).toBe(largeCursor);
  });
});

// ─── HorizonPaymentListener behaviour ────────────────────────────────────────
//
// All tests use a fake Horizon server that never makes network calls.
// The listener is constructed with txFetchRetryDelayMs: 0 to keep tests fast.

/** Build a minimal payment record with a `.transaction` stub */
function makeStreamRecord(overrides: {
  pagingToken?: string;
  txHash?: string;
  transactionFn?: () => Promise<{ memo_type?: string; memo?: string; created_at?: string }>;
  noTransactionFn?: boolean;
} = {}) {
  return {
    type: 'payment',
    id: '1',
    paging_token: overrides.pagingToken ?? 'pt-1',
    transaction_hash: overrides.txHash ?? TX_HASH,
    created_at: '2024-01-01T00:00:00Z',
    from: CUSTOMER,
    to: MERCHANT,
    amount: '10.0000000',
    asset_type: 'native',
    // A `transaction` function that returns memo details — present unless
    // noTransactionFn is set (simulates a record with no tx ref).
    ...(overrides.noTransactionFn
      ? {}
      : {
          transaction: overrides.transactionFn ?? jest.fn().mockResolvedValue({
            memo_type: 'id',
            memo: '42',
            created_at: '2024-01-01T00:00:00Z',
          }),
        }),
  };
}

/** Build a minimal listener backed by a fake Horizon server */
function makeListener(opts: {
  streamImpl: (callbacks: { onmessage: (r: unknown) => void; onerror: (e: unknown) => void }) => () => void;
  cursorStore?: InMemoryCursorStore;
  txFetchRetries?: number;
  txFetchRetryDelayMs?: number;
}) {
  const cursorStore = opts.cursorStore ?? new InMemoryCursorStore();

  // Fake Horizon server: payments().forAccount().cursor().stream() calls our impl
  const fakeServer = {
    payments: () => ({
      forAccount: () => ({
        cursor: () => ({
          stream: (callbacks: { onmessage: (r: unknown) => void; onerror: (e: unknown) => void }) =>
            opts.streamImpl(callbacks),
        }),
      }),
    }),
  };

  const listener = new HorizonPaymentListener(MERCHANT, {
    network: 'testnet',
    cursorStore,
    txFetchRetries: opts.txFetchRetries ?? 3,
    txFetchRetryDelayMs: opts.txFetchRetryDelayMs ?? 0,
  });

  // Inject the fake server
  (listener as unknown as { server: unknown }).server = fakeServer;

  return { listener, cursorStore };
}

describe('HorizonPaymentListener — tx-fetch retry (#161)', () => {
  it('emits the correct event when the transaction lookup rejects twice then succeeds', async () => {
    // Arrange: .transaction() fails twice then returns a memo-id record
    const txFn = jest.fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ memo_type: 'id', memo: '99', created_at: '2024-01-01T00:00:00Z' });

    const record = makeStreamRecord({ transactionFn: txFn });

    let onmessageCb!: (r: unknown) => void;
    const { listener } = makeListener({
      streamImpl: (cbs) => {
        onmessageCb = cbs.onmessage;
        return () => {};
      },
    });

    const payments: unknown[] = [];
    const errors: Error[] = [];
    await listener.start((e) => { payments.push(e); }, (e) => { errors.push(e); });

    // Fire the message
    onmessageCb(record);

    // Wait for the queue to drain (3 attempts × 0 ms delay + micro-tasks)
    await new Promise((r) => setTimeout(r, 50));

    expect(errors).toHaveLength(0);
    expect(payments).toHaveLength(1);
    expect((payments[0] as { memo: { type: string; value: bigint } }).memo).toEqual({
      type: 'id',
      value: 99n,
    });
    expect(txFn).toHaveBeenCalledTimes(3);

    listener.stop();
  });

  it('calls onError with the tx hash and does NOT call onPayment when all retries fail', async () => {
    const txFn = jest.fn().mockRejectedValue(new Error('horizon down'));

    const record = makeStreamRecord({ txHash: 'deadbeef1234', transactionFn: txFn });

    let onmessageCb!: (r: unknown) => void;
    const { listener } = makeListener({
      streamImpl: (cbs) => {
        onmessageCb = cbs.onmessage;
        return () => {};
      },
      txFetchRetries: 3,
    });

    const payments: unknown[] = [];
    const errors: Error[] = [];
    await listener.start((e) => { payments.push(e); }, (e) => { errors.push(e); });

    onmessageCb(record);
    await new Promise((r) => setTimeout(r, 50));

    expect(payments).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('deadbeef1234');
    expect(txFn).toHaveBeenCalledTimes(3);

    listener.stop();
  });

  it('emits { type: "none" } for a payment that genuinely has no memo (no transaction fn)', async () => {
    // A record with no `.transaction` function — treat as memo-less
    const record = makeStreamRecord({ noTransactionFn: true });

    let onmessageCb!: (r: unknown) => void;
    const { listener } = makeListener({
      streamImpl: (cbs) => {
        onmessageCb = cbs.onmessage;
        return () => {};
      },
    });

    const payments: unknown[] = [];
    const errors: Error[] = [];
    await listener.start((e) => { payments.push(e); }, (e) => { errors.push(e); });

    onmessageCb(record);
    await new Promise((r) => setTimeout(r, 50));

    expect(errors).toHaveLength(0);
    expect(payments).toHaveLength(1);
    expect((payments[0] as { memo: { type: string } }).memo).toEqual({ type: 'none' });

    listener.stop();
  });

  it('txFetchRetries and txFetchRetryDelayMs options are respected', async () => {
    const txFn = jest.fn().mockRejectedValue(new Error('fail'));
    const record = makeStreamRecord({ transactionFn: txFn });

    let onmessageCb!: (r: unknown) => void;
    const { listener } = makeListener({
      streamImpl: (cbs) => {
        onmessageCb = cbs.onmessage;
        return () => {};
      },
      txFetchRetries: 2,  // custom retry count
      txFetchRetryDelayMs: 0,
    });

    const errors: Error[] = [];
    await listener.start(() => {}, (e) => { errors.push(e); });

    onmessageCb(record);
    await new Promise((r) => setTimeout(r, 50));

    // Should have attempted exactly 2 times (the custom value)
    expect(txFn).toHaveBeenCalledTimes(2);

    listener.stop();
  });
});

describe('HorizonPaymentListener — cursor ordering (#160)', () => {
  it('does not save the cursor while the handler is still pending', async () => {
    // Arrange: a never-resolving onPayment handler
    let resolveHandler!: () => void;
    const handlerPromise = new Promise<void>((res) => { resolveHandler = res; });

    const record = makeStreamRecord({ pagingToken: 'pt-slow' });

    let onmessageCb!: (r: unknown) => void;
    const cursorStore = new InMemoryCursorStore();
    const { listener } = makeListener({
      streamImpl: (cbs) => {
        onmessageCb = cbs.onmessage;
        return () => {};
      },
      cursorStore,
    });

    await listener.start(() => handlerPromise, () => {});

    onmessageCb(record);

    // Give microtasks a chance to run, but do NOT resolve the handler yet
    await new Promise((r) => setTimeout(r, 20));

    // Cursor must NOT have been saved yet
    expect(await cursorStore.load()).toBeNull();

    // Now resolve the handler and wait for the queue to drain
    resolveHandler();
    await new Promise((r) => setTimeout(r, 20));

    expect(await cursorStore.load()).toBe('pt-slow');

    listener.stop();
  });

  it('saves the cursor after the handler resolves', async () => {
    const record = makeStreamRecord({ pagingToken: 'pt-done' });

    let onmessageCb!: (r: unknown) => void;
    const cursorStore = new InMemoryCursorStore();
    const { listener } = makeListener({
      streamImpl: (cbs) => {
        onmessageCb = cbs.onmessage;
        return () => {};
      },
      cursorStore,
    });

    await listener.start(() => {}, () => {});

    onmessageCb(record);
    await new Promise((r) => setTimeout(r, 50));

    expect(await cursorStore.load()).toBe('pt-done');

    listener.stop();
  });

  it('calls onError and still advances the cursor when the handler throws', async () => {
    const record = makeStreamRecord({ pagingToken: 'pt-throw' });

    let onmessageCb!: (r: unknown) => void;
    const cursorStore = new InMemoryCursorStore();
    const { listener } = makeListener({
      streamImpl: (cbs) => {
        onmessageCb = cbs.onmessage;
        return () => {};
      },
      cursorStore,
    });

    const errors: Error[] = [];
    await listener.start(
      () => { throw new Error('handler boom'); },
      (e) => { errors.push(e); },
    );

    onmessageCb(record);
    await new Promise((r) => setTimeout(r, 50));

    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe('handler boom');
    // Cursor still advances so one poison event cannot block the stream
    expect(await cursorStore.load()).toBe('pt-throw');

    listener.stop();
  });

  it('processes two events in arrival order and saves cursors in order', async () => {
    // Event 1 has a slow handler (resolves after event 2 would otherwise finish)
    let resolveFirst!: () => void;
    const firstDone = new Promise<void>((res) => { resolveFirst = res; });

    const rec1 = makeStreamRecord({ pagingToken: 'pt-first', txHash: TX_HASH });
    const rec2 = makeStreamRecord({ pagingToken: 'pt-second', txHash: TX_HASH + '2' });

    let onmessageCb!: (r: unknown) => void;
    const cursorStore = new InMemoryCursorStore();
    const order: string[] = [];

    const { listener } = makeListener({
      streamImpl: (cbs) => {
        onmessageCb = cbs.onmessage;
        return () => {};
      },
      cursorStore,
    });

    await listener.start(async (event) => {
      order.push(event.txHash);
      if (event.txHash === TX_HASH) {
        await firstDone;
      }
    }, () => {});

    // Fire both messages before the first handler resolves
    onmessageCb(rec1);
    onmessageCb(rec2);

    // Let event 2's microtasks queue up
    await new Promise((r) => setTimeout(r, 20));

    // First handler is still pending — cursor must not have moved past pt-first
    expect(await cursorStore.load()).toBeNull();

    // Unblock the first handler
    resolveFirst();
    await new Promise((r) => setTimeout(r, 50));

    expect(order).toEqual([TX_HASH, TX_HASH + '2']);
    // Cursors must be saved in arrival order
    expect(await cursorStore.load()).toBe('pt-second');

    listener.stop();
  });
});

describe('HorizonPaymentListener — reconnect backoff reset (#162)', () => {
  it('resets the reconnect delay to reconnectBaseMs after a successful message', async () => {
    const cursorStore = new InMemoryCursorStore();
    let onmessageCb!: (r: unknown) => Promise<void>;
    let onerrorCb!: (e: unknown) => void;
    let streamCallCount = 0;

    const { listener } = makeListener({
      streamImpl: (cbs) => {
        streamCallCount++;
        onmessageCb = cbs.onmessage as (r: unknown) => Promise<void>;
        onerrorCb = cbs.onerror;
        return () => {};
      },
      cursorStore,
    });

    // Set a known reconnectBaseMs so we can assert on the next delay
    (listener as unknown as { opts: { reconnectBaseMs: number; reconnectMaxMs: number } }).opts.reconnectBaseMs = 100;
    (listener as unknown as { opts: { reconnectBaseMs: number; reconnectMaxMs: number } }).opts.reconnectMaxMs = 10_000;

    await listener.start(() => {}, () => {});

    // 1. First error → retryCount becomes 1 → next delay would be 200 ms
    onerrorCb(new Error('err1'));
    await new Promise((r) => setTimeout(r, 20)); // let reconnect fire (delay=100 ms with exp 1)
    // After 20ms the reconnect hasn't fired yet (delay=100ms) but cursorStore.load() has
    // Let the full 100ms elapse
    await new Promise((r) => setTimeout(r, 120));

    // stream-2 should now be open (reconnect fired)
    expect(streamCallCount).toBeGreaterThanOrEqual(2);

    // 2. Trigger a successful message on the new stream — resets retryCount to 0
    const record = makeStreamRecord({ pagingToken: 'pt-1' });
    await onmessageCb(record);

    // 3. Capture the delay used on the next error
    const scheduledDelays: number[] = [];
    const origSetTimeout = global.setTimeout;
    jest.spyOn(global, 'setTimeout').mockImplementationOnce((fn, delay) => {
      scheduledDelays.push(delay as number);
      return origSetTimeout(fn as () => void, 0);
    });

    onerrorCb(new Error('err2'));
    await Promise.resolve();
    await Promise.resolve();

    // Delay must be back to base (100 ms), not the doubled value (200 ms)
    expect(scheduledDelays[0]).toBe(100);

    jest.restoreAllMocks();
    listener.stop();
  });

  it('calls the previous stop function exactly once before the new stream opens', async () => {
    const cursorStore = new InMemoryCursorStore();
    const stopCalls: string[] = [];
    let onerrorCb!: (e: unknown) => void;
    let streamCallCount = 0;

    const { listener } = makeListener({
      streamImpl: (cbs) => {
        streamCallCount++;
        onerrorCb = cbs.onerror;
        const id = `stream-${streamCallCount}`;
        return () => { stopCalls.push(id); };
      },
      cursorStore,
    });

    // Use reconnectBaseMs:0 so no real timer delay is needed
    (listener as unknown as { opts: { reconnectBaseMs: number; reconnectMaxMs: number } }).opts.reconnectBaseMs = 0;
    (listener as unknown as { opts: { reconnectBaseMs: number; reconnectMaxMs: number } }).opts.reconnectMaxMs = 0;

    await listener.start(() => {}, () => {});

    // stream-1 is now live
    onerrorCb(new Error('oops'));

    // Let the cursorStore.load() microtask and setTimeout(fn, 0) run
    await new Promise((r) => setTimeout(r, 20));

    // The old stream (stream-1) must have been stopped exactly once
    expect(stopCalls.filter((s) => s === 'stream-1')).toHaveLength(1);
    // A new stream (stream-2) must now be live
    expect(streamCallCount).toBe(2);

    listener.stop();
  });

  it('at most one stream is live at any time', async () => {
    const cursorStore = new InMemoryCursorStore();
    const liveStreams = new Set<number>();
    let onerrorCb!: (e: unknown) => void;
    let streamId = 0;

    const { listener } = makeListener({
      streamImpl: (cbs) => {
        const id = ++streamId;
        liveStreams.add(id);
        onerrorCb = cbs.onerror;
        return () => { liveStreams.delete(id); };
      },
      cursorStore,
    });

    // Use reconnectBaseMs:0 so no real timer delay is needed
    (listener as unknown as { opts: { reconnectBaseMs: number; reconnectMaxMs: number } }).opts.reconnectBaseMs = 0;
    (listener as unknown as { opts: { reconnectBaseMs: number; reconnectMaxMs: number } }).opts.reconnectMaxMs = 0;

    await listener.start(() => {}, () => {});

    expect(liveStreams.size).toBe(1);

    onerrorCb(new Error('err'));

    // Let the cursorStore.load() microtask and setTimeout(fn, 0) run
    await new Promise((r) => setTimeout(r, 20));

    // After reconnect exactly one stream must be live
    expect(liveStreams.size).toBe(1);

    listener.stop();
  });
});
