/**
 * horizon-listener.test.ts
 *
 * Tests for the Horizon record parser (pure unit tests, no network calls)
 * and the CursorStore implementations.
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
