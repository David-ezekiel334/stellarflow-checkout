/**
 * escrow-session-store.test.ts
 *
 * Shared contract tests for EscrowSessionStore implementations, run against
 * both the in-memory store and the SQLite store (issue #176). Anything the
 * escrow router relies on — create/get/update/delete semantics, session-id
 * monotonicity, amount fidelity as bigint strings — is asserted identically
 * for both backends here, so a future persistent implementation (Postgres,
 * Redis, …) can prove itself by running the same suite.
 *
 * SQLite-specific restart behaviour is covered by the dedicated describe
 * blocks at the bottom: close + reopen on the same file must return sessions
 * created before the restart and must seed the session-id counter from the
 * highest stored value.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { InMemoryEscrowSessionStore } from '../escrow-router';
import { SqliteEscrowSessionStore } from '../sqlite-store';
import type { EscrowSessionStore } from '../escrow-router';
import type { EscrowCheckoutSession } from '../escrow-session';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const PAYER = 'GDFP7HHS3FG4KKGJB7KYYPGCXUZAELKEFQEHGDXJVLYKFYHY66DXJ3OB';
const MERCHANT = 'GA6STQRDL2QOX7L4CQT5KBTLBBES7XJ5ZEPCTEPEPTBJ6TZ2S352IZC';
const TOKEN_CONTRACT = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
// A 20-digit amount: longer than Number.MAX_SAFE_INTEGER digits of precision,
// so any float coercion would corrupt it.
const AMOUNT = '9007199254740993';

function makeParams(): Parameters<EscrowSessionStore['create']>[0] {
  return {
    payerAddress: PAYER,
    merchantAddress: MERCHANT,
    tokenContractId: TOKEN_CONTRACT,
    amount: AMOUNT,
    requestedTimeoutLedgers: 1200,
    network: 'testnet',
    contractId: CONTRACT,
  };
}

// ─── Shared contract suite ───────────────────────────────────────────────────

/**
 * Run the identical behavioural suite against one store instance.
 * `label` only names the describe block.
 */
function runStoreContractSuite(label: string, makeStore: () => EscrowSessionStore): void {
  describe(label, () => {
    let store: EscrowSessionStore;

    beforeEach(() => {
      store = makeStore();
    });

    it('create assigns a pending session with a 64-hex orderId and the full amount as remainingAmount', async () => {
      const session = await store.create(makeParams());
      expect(session.orderId).toMatch(/^[0-9a-f]{64}$/);
      expect(session.sessionId).toMatch(/^\d+$/);
      expect(session.status).toBe('pending');
      expect(session.remainingAmount).toBe(AMOUNT);
      expect(session.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(session.payerUnlockLedger).toBeUndefined();
    });

    it('get returns the created session with every field intact', async () => {
      const created = await store.create(makeParams());
      const fetched = await store.get(created.orderId);
      expect(fetched).toEqual(created);
    });

    it('update merges a partial patch without touching other fields', async () => {
      const created = await store.create(makeParams());
      await store.update(created.orderId, {
        status: 'deposited',
        remainingAmount: '1',
        payerUnlockLedger: 3482156,
      });
      const updated = await store.get(created.orderId);
      expect(updated).toMatchObject({
        sessionId: created.sessionId,
        orderId: created.orderId,
        payerAddress: PAYER,
        merchantAddress: MERCHANT,
        tokenContractId: TOKEN_CONTRACT,
        amount: AMOUNT,
        remainingAmount: '1',
        requestedTimeoutLedgers: 1200,
        network: 'testnet',
        status: 'deposited',
        createdAt: created.createdAt,
        payerUnlockLedger: 3482156,
        contractId: CONTRACT,
      });
    });

    it('update for an unknown orderId is a no-op', async () => {
      const created = await store.create(makeParams());
      await store.update(`${'0'.repeat(64)}`, { status: 'refunded' });
      const untouched = await store.get(created.orderId);
      expect(untouched?.status).toBe('pending');
    });

    it('delete removes the session so get returns undefined', async () => {
      const created = await store.create(makeParams());
      await store.delete(created.orderId);
      expect(await store.get(created.orderId)).toBeUndefined();
    });

    it('sessionIds increase monotonically across creates', async () => {
      const first = await store.create(makeParams());
      const second = await store.create(makeParams());
      const third = await store.create(makeParams());
      expect(BigInt(second.sessionId)).toBeGreaterThan(BigInt(first.sessionId));
      expect(BigInt(third.sessionId)).toBeGreaterThan(BigInt(second.sessionId));
    });
  });
}

runStoreContractSuite('InMemoryEscrowSessionStore — shared contract', () => new InMemoryEscrowSessionStore());

describe('SqliteEscrowSessionStore — shared contract', () => {
  let store: SqliteEscrowSessionStore;

  beforeEach(() => {
    store = new SqliteEscrowSessionStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  it('create assigns a pending session with a 64-hex orderId and the full amount as remainingAmount', async () => {
    const session = await store.create(makeParams());
    expect(session.orderId).toMatch(/^[0-9a-f]{64}$/);
    expect(session.sessionId).toMatch(/^\d+$/);
    expect(session.status).toBe('pending');
    expect(session.remainingAmount).toBe(AMOUNT);
  });

  it('get returns the created session with every field intact', async () => {
    const created = await store.create(makeParams());
    const fetched = await store.get(created.orderId);
    expect(fetched).toEqual(created);
  });

  it('update merges a partial patch without touching other fields', async () => {
    const created = await store.create(makeParams());
    await store.update(created.orderId, { status: 'deposited', remainingAmount: '1' });
    const updated = await store.get(created.orderId);
    expect(updated).toMatchObject({
      amount: AMOUNT,
      remainingAmount: '1',
      status: 'deposited',
      sessionId: created.sessionId,
    });
  });

  it('update for an unknown orderId is a no-op', async () => {
    const created = await store.create(makeParams());
    await store.update('0'.repeat(64), { status: 'refunded' });
    expect((await store.get(created.orderId))?.status).toBe('pending');
  });

  it('delete removes the session so get returns undefined', async () => {
    const created = await store.create(makeParams());
    await store.delete(created.orderId);
    expect(await store.get(created.orderId)).toBeUndefined();
  });

  it('amounts round-trip as exact decimal strings beyond Number precision', async () => {
    const created = await store.create({ ...makeParams(), amount: AMOUNT });
    await store.update(created.orderId, { remainingAmount: '9007199254740992' });
    const updated = await store.get(created.orderId);
    expect(updated?.amount).toBe(AMOUNT);
    expect(updated?.remainingAmount).toBe('9007199254740992');
  });

  it('payerUnlockLedger round-trips as undefined when unset and as a number when set', async () => {
    const created = await store.create(makeParams());
    expect((await store.get(created.orderId))?.payerUnlockLedger).toBeUndefined();
    await store.update(created.orderId, { payerUnlockLedger: 3482156 });
    expect((await store.get(created.orderId))?.payerUnlockLedger).toBe(3482156);
  });
});

// ─── SqliteEscrowSessionStore — restart simulation ──────────────────────────

describe('SqliteEscrowSessionStore — restart simulation', () => {
  it('a session created before close is returned by the reopened store', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-escrow-store-restart-'));
    const dbPath = path.join(dir, 'escrow.db');
    try {
      const first = new SqliteEscrowSessionStore(dbPath);
      const created: EscrowCheckoutSession = await first.create(makeParams());
      first.close();

      const second = new SqliteEscrowSessionStore(dbPath);
      const fetched = await second.get(created.orderId);
      expect(fetched).toEqual(created);
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the sessionId counter is seeded from the highest stored session_id after a restart', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-escrow-store-counter-'));
    const dbPath = path.join(dir, 'escrow.db');
    try {
      const first = new SqliteEscrowSessionStore(dbPath);
      const one = await first.create(makeParams());
      const two = await first.create(makeParams());
      const three = await first.create(makeParams());
      first.close();

      const second = new SqliteEscrowSessionStore(dbPath);
      const four = await second.create(makeParams());
      expect(BigInt(four.sessionId)).toBeGreaterThan(BigInt(three.sessionId));
      expect(new Set([one.sessionId, two.sessionId, three.sessionId, four.sessionId]).size).toBe(4);
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
