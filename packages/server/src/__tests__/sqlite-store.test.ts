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

// ─── SqliteIdempotencyStore — WAL mode ────────────────────────────────────────

describe('SqliteIdempotencyStore — WAL mode', () => {
  it('activates WAL journal_mode on a temp file database', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-wal-'));
    const dbPath = path.join(dir, 'idem.db');
    try {
      const store = new SqliteIdempotencyStore(dbPath);
      // Inspect the journal_mode via a raw Database connection opened on the same file
      const db = (store as unknown as { db: Database.Database }).db;
      const row = db.pragma('journal_mode') as Array<{ journal_mode: string }>;
      expect(row[0].journal_mode).toBe('wal');
      store.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips WAL for :memory: (no error)', () => {
    // If applyWalPragmas throws on :memory: this test fails
    const store = new SqliteIdempotencyStore(':memory:');
    store.close();
  });
});

// ─── SqliteIdempotencyStore — seen_at migration ───────────────────────────────

describe('SqliteIdempotencyStore — seen_at migration', () => {
  it('adds seen_at column to a legacy database without losing rows', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-idem-legacy-'));
    const dbPath = path.join(dir, 'idem.db');
    try {
      // Create a legacy database with the old schema (no seen_at column)
      const legacy = new Database(dbPath);
      legacy.exec(`
        CREATE TABLE seen_tx_hashes (
          tx_hash TEXT PRIMARY KEY
        )
      `);
      legacy.prepare('INSERT INTO seen_tx_hashes (tx_hash) VALUES (?)').run('legacy-hash-1');
      legacy.prepare('INSERT INTO seen_tx_hashes (tx_hash) VALUES (?)').run('legacy-hash-2');
      legacy.close();

      // Opening the store migrates in place
      const store = new SqliteIdempotencyStore(dbPath);
      // Legacy rows must still be found
      expect(await store.has('legacy-hash-1')).toBe(true);
      expect(await store.has('legacy-hash-2')).toBe(true);
      // New records get a non-null seen_at
      await store.record('new-hash');
      expect(await store.has('new-hash')).toBe(true);
      store.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ─── SqliteIdempotencyStore — prune ──────────────────────────────────────────

describe('SqliteIdempotencyStore — prune', () => {
  it('prune removes only rows older than the cutoff and returns the count', async () => {
    const store = new SqliteIdempotencyStore(':memory:');

    // Record three hashes. We then reach into the db to backdate two of them.
    await store.record('hash-old-1');
    await store.record('hash-old-2');
    await store.record('hash-new');

    // Backdate the two "old" hashes by 2 hours
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    const db = (store as unknown as { db: Database.Database }).db;
    db.prepare("UPDATE seen_tx_hashes SET seen_at = ? WHERE tx_hash IN ('hash-old-1', 'hash-old-2')").run(twoHoursAgo);

    // Prune rows older than 1 hour
    const deleted = store.prune(60 * 60 * 1000);
    expect(deleted).toBe(2);

    expect(await store.has('hash-old-1')).toBe(false);
    expect(await store.has('hash-old-2')).toBe(false);
    expect(await store.has('hash-new')).toBe(true);

    store.close();
  });

  it('prune keeps legacy rows with null seen_at', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-prune-legacy-'));
    const dbPath = path.join(dir, 'idem.db');
    try {
      // Legacy database — no seen_at column
      const legacy = new Database(dbPath);
      legacy.exec(`CREATE TABLE seen_tx_hashes (tx_hash TEXT PRIMARY KEY)`);
      legacy.prepare('INSERT INTO seen_tx_hashes (tx_hash) VALUES (?)').run('legacy-null');
      legacy.close();

      const store = new SqliteIdempotencyStore(dbPath);
      // Prune with a very large window — legacy row must survive
      const deleted = store.prune(0); // cutoff = now, so anything with seen_at < now is eligible
      // The legacy row has seen_at = NULL, so it must NOT be deleted
      expect(await store.has('legacy-null')).toBe(true);
      // prune returns 0 since only the legacy row exists and it has null seen_at
      expect(deleted).toBe(0);
      store.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prune returns 0 when no rows are older than the cutoff', async () => {
    const store = new SqliteIdempotencyStore(':memory:');
    await store.record('recent-hash');
    // Prune with 0ms window — but cutoff is Date.now() so nothing qualifies
    // since we just inserted it at ~Date.now()
    const deleted = store.prune(60 * 60 * 1000); // 1 hour — nothing is that old
    expect(deleted).toBe(0);
    expect(await store.has('recent-hash')).toBe(true);
    store.close();
  });
});
