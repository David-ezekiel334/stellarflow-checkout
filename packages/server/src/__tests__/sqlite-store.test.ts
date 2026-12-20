/**
 * sqlite-store.test.ts
 *
 * Tests for SqliteSessionStore and SqliteIdempotencyStore using an in-memory
 * database (':memory:'). No files are created or left behind.
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SqliteSessionStore, SqliteIdempotencyStore } from '../sqlite-store';
import type { CheckoutSession } from '@stellarflow/core';

const MERCHANT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const NOW = Date.now();

function makeSession(orderId: bigint, overrides: Partial<CheckoutSession> = {}): CheckoutSession {
  return {
    orderId,
    label: `Order #${orderId}`,
    asset: { code: 'XLM' },
    amount: '100.0000000',
    destination: MERCHANT,
    expiresAt: NOW + 300_000,
    status: 'pending',
    network: 'testnet',
    ...overrides,
  };
}

// ─── SqliteSessionStore — WAL mode ───────────────────────────────────────────

describe('SqliteSessionStore — WAL mode', () => {
  it('activates WAL journal_mode on a temp file database', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-wal-sess-'));
    const dbPath = path.join(dir, 'sessions.db');
    try {
      const store = new SqliteSessionStore(dbPath);
      const db = (store as unknown as { db: Database.Database }).db;
      const row = db.pragma('journal_mode') as Array<{ journal_mode: string }>;
      expect(row[0].journal_mode).toBe('wal');
      store.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips WAL for :memory: (no error)', () => {
    const store = new SqliteSessionStore(':memory:');
    store.close();
  });
});

// ─── SqliteSessionStore — listByStatus ───────────────────────────────────────

describe('SqliteSessionStore — listByStatus', () => {
  let store: SqliteSessionStore;

  beforeEach(() => {
    store = new SqliteSessionStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  it('returns only sessions matching the requested statuses', async () => {
    await store.create(makeSession(1n, { status: 'pending' }));
    await store.create(makeSession(2n, { status: 'paid' }));
    await store.create(makeSession(3n, { status: 'pending' }));

    const pending = await store.listByStatus(['pending']);
    expect(pending).toHaveLength(2);
    expect(pending.every((s) => s.status === 'pending')).toBe(true);
  });

  it('returns sessions ordered by orderId ascending', async () => {
    await store.create(makeSession(3n, { status: 'pending' }));
    await store.create(makeSession(1n, { status: 'pending' }));
    await store.create(makeSession(2n, { status: 'pending' }));

    const results = await store.listByStatus(['pending']);
    expect(results.map((s) => s.orderId)).toEqual([1n, 2n, 3n]);
  });

  it('respects the limit option', async () => {
    for (let i = 1n; i <= 5n; i++) {
      await store.create(makeSession(i, { status: 'pending' }));
    }
    const page = await store.listByStatus(['pending'], { limit: 2 });
    expect(page).toHaveLength(2);
  });

  it('respects the cursor option for pagination', async () => {
    for (let i = 1n; i <= 5n; i++) {
      await store.create(makeSession(i, { status: 'pending' }));
    }
    const page1 = await store.listByStatus(['pending'], { limit: 2 });
    const cursor = page1[page1.length - 1].orderId;
    const page2 = await store.listByStatus(['pending'], { limit: 2, cursor });
    // cursor is exclusive — page2 should start after the last id on page1
    expect(page2.every((s) => s.orderId > cursor)).toBe(true);
    expect(page2).toHaveLength(2);

    const page3 = await store.listByStatus(['pending'], { limit: 2, cursor: page2[page2.length - 1].orderId });
    expect(page3).toHaveLength(1);
  });

  it('filters by expiredBefore', async () => {
    const expiredAt = NOW - 1000;
    const futureAt = NOW + 300_000;
    await store.create(makeSession(1n, { status: 'pending', expiresAt: expiredAt }));
    await store.create(makeSession(2n, { status: 'pending', expiresAt: futureAt }));

    const expired = await store.listByStatus(['pending'], { expiredBefore: NOW });
    expect(expired).toHaveLength(1);
    expect(expired[0].orderId).toBe(1n);
  });

  it('returns empty array when no sessions match', async () => {
    await store.create(makeSession(1n, { status: 'paid' }));
    const results = await store.listByStatus(['pending']);
    expect(results).toEqual([]);
  });

  it('accepts multiple statuses', async () => {
    await store.create(makeSession(1n, { status: 'pending' }));
    await store.create(makeSession(2n, { status: 'submitting' }));
    await store.create(makeSession(3n, { status: 'paid' }));

    const results = await store.listByStatus(['pending', 'submitting']);
    expect(results).toHaveLength(2);
  });
});

// ─── SqliteSessionStore ───────────────────────────────────────────────────────

describe('SqliteSessionStore', () => {
  let store: SqliteSessionStore;

  beforeEach(() => {
    store = new SqliteSessionStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  it('returns null for an unknown orderId', async () => {
    expect(await store.get(999n)).toBeNull();
  });

  it('creates and retrieves a session', async () => {
    const session = makeSession(1n);
    await store.create(session);
    const retrieved = await store.get(1n);
    expect(retrieved).toEqual(session);
  });

  it('round-trips a USDC session preserving asset issuer', async () => {
    const session = makeSession(2n, {
      asset: { code: 'USDC', issuer: MERCHANT },
    });
    await store.create(session);
    const retrieved = await store.get(2n);
    expect(retrieved!.asset).toEqual({ code: 'USDC', issuer: MERCHANT });
  });

  it('updateStatus changes the session status', async () => {
    await store.create(makeSession(1n));
    await store.updateStatus(1n, 'paid');
    expect((await store.get(1n))!.status).toBe('paid');
  });

  it('updateStatus is a no-op for unknown orderId', async () => {
    await expect(store.updateStatus(999n, 'paid')).resolves.toBeUndefined();
  });

  it('list returns all created sessions', async () => {
    await store.create(makeSession(1n));
    await store.create(makeSession(2n));
    await store.create(makeSession(3n));
    const all = await store.list();
    expect(all).toHaveLength(3);
  });

  it('list returns empty array when no sessions exist', async () => {
    expect(await store.list()).toEqual([]);
  });

  it('round-trips a large orderId (bigint)', async () => {
    const bigId = 9007199254740993n; // > Number.MAX_SAFE_INTEGER
    await store.create(makeSession(bigId));
    const retrieved = await store.get(bigId);
    expect(retrieved!.orderId).toBe(bigId);
  });

  it('round-trips the session token', async () => {
    const session = makeSession(5n, {
      sessionToken: 'a'.repeat(64),
    });
    await store.create(session);
    const retrieved = await store.get(5n);
    expect(retrieved!.sessionToken).toBe('a'.repeat(64));
  });

  it('returns sessions without a session token (legacy rows) as tokenless', async () => {
    await store.create(makeSession(6n));
    const retrieved = await store.get(6n);
    expect(retrieved!.sessionToken).toBeUndefined();
  });

  it('adds the session_token column to a legacy database', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-sqlite-legacy-'));
    const dbPath = path.join(dir, 'legacy.db');
    try {
      // Create a database with the pre-token schema, as an older deployment
      // would have written it, and seed one legacy row.
      const legacy = new Database(dbPath);
      legacy.exec(`
        CREATE TABLE sessions (
          order_id    TEXT PRIMARY KEY,
          label       TEXT NOT NULL,
          asset_code  TEXT NOT NULL,
          asset_issuer TEXT,
          amount      TEXT NOT NULL,
          destination TEXT NOT NULL,
          expires_at  INTEGER NOT NULL,
          status      TEXT NOT NULL,
          network     TEXT NOT NULL
        )
      `);
      legacy.prepare(`
        INSERT INTO sessions
          (order_id, label, asset_code, asset_issuer, amount, destination, expires_at, status, network)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('7', 'Legacy Order', 'XLM', null, '1.0000000', MERCHANT, NOW + 1000, 'pending', 'testnet');
      legacy.close();

      // Opening the store with the legacy file must migrate in place and keep
      // serving both the legacy row and new token-bearing rows.
      const migrated = new SqliteSessionStore(dbPath);
      const legacyRow = await migrated.get(7n);
      expect(legacyRow!.label).toBe('Legacy Order');
      expect(legacyRow!.sessionToken).toBeUndefined();

      await migrated.create(makeSession(8n, { sessionToken: 'b'.repeat(64) }));
      const tokenRow = await migrated.get(8n);
      expect(tokenRow!.sessionToken).toBe('b'.repeat(64));
      migrated.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('updateStatus through all lifecycle statuses', async () => {
    await store.create(makeSession(1n));
    const statuses = ['submitting', 'paid', 'review_required', 'underpayment', 'wrong_asset', 'expired'] as const;
    for (const s of statuses) {
      await store.updateStatus(1n, s);
      expect((await store.get(1n))!.status).toBe(s);
    }
  });
});

// ─── SqliteSessionStore — nextOrderId and restart simulation ─────────────────

describe('SqliteSessionStore — nextOrderId', () => {
  it('returns 1n for a fresh empty store', async () => {
    const store = new SqliteSessionStore(':memory:');
    expect(await store.nextOrderId()).toBe(1n);
    store.close();
  });

  it('advances on successive calls', async () => {
    const store = new SqliteSessionStore(':memory:');
    expect(await store.nextOrderId()).toBe(1n);
    expect(await store.nextOrderId()).toBe(2n);
    expect(await store.nextOrderId()).toBe(3n);
    store.close();
  });

  it('a manager over a file with order ids 1–3 assigns 4 as the next order id', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-restart-'));
    const dbPath = path.join(dir, 'sessions.db');
    try {
      // First instance: create sessions with ids 1, 2, 3
      const first = new SqliteSessionStore(dbPath);
      await first.create(makeSession(1n));
      await first.create(makeSession(2n));
      await first.create(makeSession(3n));
      first.close();

      // Second instance simulates a process restart
      const second = new SqliteSessionStore(dbPath);
      const nextId = await second.nextOrderId();
      expect(nextId).toBe(4n);
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a session created before reopen is still returned by the second instance (restart simulation)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-restart-'));
    const dbPath = path.join(dir, 'sessions.db');
    try {
      const first = new SqliteSessionStore(dbPath);
      await first.create(makeSession(1n, { label: 'Pre-restart order' }));
      first.close();

      // Second instance simulates a process restart
      const second = new SqliteSessionStore(dbPath);
      const retrieved = await second.get(1n);
      expect(retrieved).not.toBeNull();
      expect(retrieved!.label).toBe('Pre-restart order');
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creating a session whose id already exists throws instead of overwriting', async () => {
    const store = new SqliteSessionStore(':memory:');
    await store.create(makeSession(1n, { label: 'Original' }));
    // Attempting to insert with the same order_id must throw (plain INSERT, no OR REPLACE)
    await expect(store.create(makeSession(1n, { label: 'Overwrite attempt' }))).rejects.toThrow();
    // The original row must be intact
    expect((await store.get(1n))!.label).toBe('Original');
    store.close();
  });
});

// ─── SqliteSessionStore.transitionStatus ─────────────────────────────────────

describe('SqliteSessionStore.transitionStatus', () => {
  let store: SqliteSessionStore;

  beforeEach(() => {
    store = new SqliteSessionStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  it('applies the transition and returns true when current status is in expectedFrom', async () => {
    await store.create(makeSession(1n));
    const result = await store.transitionStatus(1n, ['pending'], 'submitting');
    expect(result).toBe(true);
    expect((await store.get(1n))!.status).toBe('submitting');
  });

  it('returns false and makes no change when current status is not in expectedFrom', async () => {
    await store.create(makeSession(1n, { status: 'paid' }));
    const result = await store.transitionStatus(1n, ['pending', 'submitting'], 'expired');
    expect(result).toBe(false);
    expect((await store.get(1n))!.status).toBe('paid');
  });

  it('accepts multiple expectedFrom values and transitions when any match', async () => {
    await store.create(makeSession(1n, { status: 'submitting' }));
    const result = await store.transitionStatus(1n, ['pending', 'submitting'], 'expired');
    expect(result).toBe(true);
    expect((await store.get(1n))!.status).toBe('expired');
  });

  it('returns false for an unknown orderId', async () => {
    expect(await store.transitionStatus(999n, ['pending'], 'expired')).toBe(false);
  });

  it('returns false when expectedFrom is empty', async () => {
    await store.create(makeSession(1n));
    expect(await store.transitionStatus(1n, [], 'expired')).toBe(false);
    expect((await store.get(1n))!.status).toBe('pending');
  });
});

// ─── SqliteIdempotencyStore ───────────────────────────────────────────────────

describe('SqliteIdempotencyStore', () => {
  let store: SqliteIdempotencyStore;

  beforeEach(() => {
    store = new SqliteIdempotencyStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  it('returns false for an unseen txHash', async () => {
    expect(await store.has('deadbeef')).toBe(false);
  });

  it('returns true after recording a txHash', async () => {
    await store.record('deadbeef');
    expect(await store.has('deadbeef')).toBe(true);
  });

  it('record is idempotent — recording twice does not throw', async () => {
    await store.record('deadbeef');
    await expect(store.record('deadbeef')).resolves.toBeUndefined();
    expect(await store.has('deadbeef')).toBe(true);
  });

  it('different hashes are independent', async () => {
    await store.record('hash-a');
    expect(await store.has('hash-a')).toBe(true);
    expect(await store.has('hash-b')).toBe(false);
  });

  it('records multiple hashes', async () => {
    const hashes = ['aaa', 'bbb', 'ccc'];
    for (const h of hashes) await store.record(h);
    for (const h of hashes) expect(await store.has(h)).toBe(true);
  });
});
