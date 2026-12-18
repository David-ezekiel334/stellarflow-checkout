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
