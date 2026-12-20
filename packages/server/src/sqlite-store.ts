/**
 * sqlite-store.ts
 *
 * SQLite-backed implementations of SessionStore and IdempotencyStore.
 * Uses better-sqlite3 (synchronous API) which fits Node's single-process
 * event loop without requiring async/await overhead for every statement.
 *
 * Usage:
 *   import { SqliteSessionStore, SqliteIdempotencyStore, SqliteEscrowSessionStore } from '@stellarflow/server';
 *
 *   const sessionStore = new SqliteSessionStore('./sessions.db');
 *   const idempotencyStore = new SqliteIdempotencyStore('./sessions.db');
 *   const escrowStore = new SqliteEscrowSessionStore('./sessions.db');
 *   // Or share one file:
 *   const store = new SqliteSessionStore('./data.db');
 *   const idem  = new SqliteIdempotencyStore('./data.db');
 *   const escrow = new SqliteEscrowSessionStore('./data.db');
 *
 * For tests, pass ':memory:' as the path to use an in-memory database that
 * leaves no files behind.
 *
 * WAL mode:
 *   File databases (any path that is not ':memory:') are opened with
 *   PRAGMA journal_mode = WAL, synchronous = NORMAL, and busy_timeout = 5000.
 *   WAL mode is skipped for ':memory:' because SQLite does not allow it on
 *   shared-cache in-memory databases. These settings allow multiple reader
 *   connections to coexist with one writer without blocking, and tolerate up
 *   to 5 seconds of write contention before returning SQLITE_BUSY.
 */

import Database from 'better-sqlite3';
import type { SessionStore } from './session-manager';
import type { EscrowSessionStore } from './escrow-router';
import { generateOrderId, type EscrowCheckoutSession, type EscrowSessionStatus } from './escrow-session';
import type { IdempotencyStore } from '@stellarflow/core';
import type { CheckoutSession, PaymentStatus, Asset, StellarNetwork } from '@stellarflow/core';

// ─── WAL helper ───────────────────────────────────────────────────────────────

/**
 * Apply WAL journal mode and recommended pragmas to a file database.
 * Skipped for ':memory:' because SQLite does not support WAL on in-memory
 * databases (attempting it is a no-op per SQLite docs, but we skip it
 * explicitly for clarity).
 */
function applyWalPragmas(db: Database.Database, dbPath: string): void {
  if (dbPath === ':memory:') return;
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
}

// ─── SqliteSessionStore ───────────────────────────────────────────────────────

/**
 * SQLite-backed SessionStore.
 *
 * Schema (created automatically on first use):
 *   sessions (
 *     order_id   TEXT PRIMARY KEY,  -- BigInt stored as decimal string
 *     label      TEXT NOT NULL,
 *     asset_code TEXT NOT NULL,
 *     asset_issuer TEXT,            -- NULL for XLM
 *     amount     TEXT NOT NULL,
 *     destination TEXT NOT NULL,
 *     expires_at INTEGER NOT NULL,  -- Unix milliseconds
 *     status     TEXT NOT NULL,
 *     network    TEXT NOT NULL,
 *     session_token TEXT  -- 64-hex per-session capability; NULL for legacy rows
 *   )
 *
 * Databases created by older versions are migrated in place: a PRAGMA
 * table_info check adds the session_token column with
 * ALTER TABLE sessions ADD COLUMN session_token TEXT when it is missing.
 */
export class SqliteSessionStore implements SessionStore {
  private readonly db: Database.Database;
  private orderIdCounter: bigint;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    applyWalPragmas(this.db, dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        order_id    TEXT PRIMARY KEY,
        label       TEXT NOT NULL,
        asset_code  TEXT NOT NULL,
        asset_issuer TEXT,
        amount      TEXT NOT NULL,
        destination TEXT NOT NULL,
        expires_at  INTEGER NOT NULL,
        status      TEXT NOT NULL,
        network     TEXT NOT NULL,
        session_token TEXT
      )
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_sessions_status_expires
        ON sessions(status, expires_at)
    `);
    this.migrateSessionTokenColumn();
    // Seed the in-process counter from the highest stored order_id so that a
    // process restart never re-issues an ID already in the database.
    const row = this.db.prepare('SELECT MAX(CAST(order_id AS INTEGER)) AS max_id FROM sessions').get() as { max_id: number | null };
    this.orderIdCounter = row.max_id !== null ? BigInt(row.max_id) + 1n : 1n;
  }

  /**
   * In-place migration for databases created before session_token existed.
   * CREATE TABLE IF NOT EXISTS does not alter an existing table, so the column
   * is added explicitly when the pragma reports it missing.
   */
  private migrateSessionTokenColumn(): void {
    const columns = this.db
      .prepare('PRAGMA table_info(sessions)')
      .all() as Array<{ name: string }>;
    const hasTokenColumn = columns.some((c) => c.name === 'session_token');
    if (!hasTokenColumn) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN session_token TEXT');
    }
  }

  async nextOrderId(): Promise<bigint> {
    return this.orderIdCounter++;
  }

  async create(session: CheckoutSession): Promise<void> {
    const issuer = session.asset.code === 'USDC' ? (session.asset as { code: 'USDC'; issuer: string }).issuer : null;
    this.db.prepare(`
      INSERT INTO sessions
        (order_id, label, asset_code, asset_issuer, amount, destination, expires_at, status, network, session_token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      session.orderId.toString(),
      session.label,
      session.asset.code,
      issuer,
      session.amount,
      session.destination,
      session.expiresAt,
      session.status,
      session.network,
      session.sessionToken ?? null,
    );
  }

  async get(orderId: bigint): Promise<CheckoutSession | null> {
    const row = this.db.prepare('SELECT * FROM sessions WHERE order_id = ?').get(orderId.toString()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return rowToSession(row);
  }

  async updateStatus(orderId: bigint, status: PaymentStatus): Promise<void> {
    this.db.prepare('UPDATE sessions SET status = ? WHERE order_id = ?').run(status, orderId.toString());
  }

  async transitionStatus(
    orderId: bigint,
    expectedFrom: PaymentStatus[],
    to: PaymentStatus,
  ): Promise<boolean> {
    if (expectedFrom.length === 0) return false;
    // Build parameterised IN clause: UPDATE … WHERE order_id = ? AND status IN (?,?,…)
    const placeholders = expectedFrom.map(() => '?').join(', ');
    const result = this.db
      .prepare(
        `UPDATE sessions SET status = ? WHERE order_id = ? AND status IN (${placeholders})`,
      )
      .run(to, orderId.toString(), ...expectedFrom) as { changes: number };
    return result.changes > 0;
  }

  async list(): Promise<CheckoutSession[]> {
    const rows = this.db.prepare('SELECT * FROM sessions').all() as Record<string, unknown>[];
    return rows.map(rowToSession);
  }

  async listByStatus(
    statuses: PaymentStatus[],
    opts: { expiredBefore?: number; limit?: number; cursor?: bigint } = {},
  ): Promise<CheckoutSession[]> {
    if (statuses.length === 0) return [];
    const { expiredBefore, limit = 100, cursor } = opts;
    const placeholders = statuses.map(() => '?').join(', ');
    const params: unknown[] = [...statuses];
    let sql = `SELECT * FROM sessions WHERE status IN (${placeholders})`;
    if (expiredBefore !== undefined) {
      sql += ' AND expires_at < ?';
      params.push(expiredBefore);
    }
    if (cursor !== undefined) {
      sql += ' AND CAST(order_id AS INTEGER) > ?';
      params.push(cursor.toString());
    }
    sql += ' ORDER BY CAST(order_id AS INTEGER) ASC';
    sql += ' LIMIT ?';
    params.push(limit);
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(rowToSession);
  }

  /** Close the database connection. */
  close(): void {
    this.db.close();
  }
}

function rowToSession(row: Record<string, unknown>): CheckoutSession {
  const asset: Asset =
    row['asset_code'] === 'USDC'
      ? { code: 'USDC', issuer: row['asset_issuer'] as string }
      : { code: 'XLM' };
  return {
    orderId: BigInt(row['order_id'] as string),
    label: row['label'] as string,
    asset,
    amount: row['amount'] as string,
    destination: row['destination'] as string,
    expiresAt: row['expires_at'] as number,
    status: row['status'] as PaymentStatus,
    network: row['network'] as StellarNetwork,
    sessionToken: (row['session_token'] as string | null) ?? undefined,
  };
}

// ─── SqliteEscrowSessionStore ─────────────────────────────────────────────────

/**
 * SQLite-backed EscrowSessionStore for the Soroban escrow checkout mode.
 *
 * Schema (created automatically on first use):
 *   escrow_sessions (
 *     order_id           TEXT PRIMARY KEY,  -- 64-hex on-chain order_id
 *     session_id         TEXT NOT NULL,     -- counter stored as decimal string
 *     payer_address      TEXT NOT NULL,
 *     merchant_address   TEXT NOT NULL,
 *     token_contract_id  TEXT NOT NULL,
 *     amount             TEXT NOT NULL,     -- bigint string, stored losslessly
 *     remaining_amount   TEXT NOT NULL,     -- bigint string
 *     requested_timeout_ledgers INTEGER NOT NULL,
 *     network            TEXT NOT NULL,
 *     status             TEXT NOT NULL,
 *     created_at         TEXT NOT NULL,     -- ISO timestamp
 *     payer_unlock_ledger INTEGER,          -- NULL until the deposit confirms
 *     contract_id        TEXT NOT NULL
 *   )
 *
 * The sessionId counter is seeded from the highest stored session_id so a
 * process restart never re-issues an identifier already in the database —
 * the same guarantee SqliteSessionStore gives the classic checkout flow.
 * Amounts stay decimal strings end to end; nothing is floated.
 *
 * The store opens its own connection, so it can share one database file with
 * SqliteSessionStore / SqliteIdempotencyStore (the demo wiring passes the same
 * SQLITE_DB_PATH to all three).
 */
export class SqliteEscrowSessionStore implements EscrowSessionStore {
  private readonly db: Database.Database;
  private sessionIdCounter: bigint;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    applyWalPragmas(this.db, dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS escrow_sessions (
        order_id    TEXT PRIMARY KEY,
        session_id  TEXT NOT NULL,
        payer_address TEXT NOT NULL,
        merchant_address TEXT NOT NULL,
        token_contract_id TEXT NOT NULL,
        amount      TEXT NOT NULL,
        remaining_amount TEXT NOT NULL,
        requested_timeout_ledgers INTEGER NOT NULL,
        network     TEXT NOT NULL,
        status      TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        payer_unlock_ledger INTEGER,
        contract_id TEXT NOT NULL
      )
    `);
    // Seed the counter from the highest stored session_id so a restart never
    // re-issues an id already persisted.
    const row = this.db
      .prepare('SELECT MAX(CAST(session_id AS INTEGER)) AS max_id FROM escrow_sessions')
      .get() as { max_id: number | null };
    this.sessionIdCounter = row.max_id !== null ? BigInt(row.max_id) : 0n;
  }

  async create(
    params: Omit<
      EscrowCheckoutSession,
      'sessionId' | 'orderId' | 'status' | 'createdAt' | 'remainingAmount'
    >,
  ): Promise<EscrowCheckoutSession> {
    this.sessionIdCounter += 1n;
    const sessionId = this.sessionIdCounter.toString();
    const orderId = generateOrderId();
    const createdAt = new Date().toISOString();
    const status: EscrowSessionStatus = 'pending';
    const remainingAmount = params.amount;
    this.db.prepare(`
      INSERT INTO escrow_sessions
        (order_id, session_id, payer_address, merchant_address, token_contract_id,
         amount, remaining_amount, requested_timeout_ledgers, network, status,
         created_at, payer_unlock_ledger, contract_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderId,
      sessionId,
      params.payerAddress,
      params.merchantAddress,
      params.tokenContractId,
      params.amount,
      remainingAmount,
      params.requestedTimeoutLedgers,
      params.network,
      status,
      createdAt,
      null,
      params.contractId,
    );
    return {
      ...params,
      sessionId,
      orderId,
      remainingAmount,
      status,
      createdAt,
    };
  }

  async get(orderId: string): Promise<EscrowCheckoutSession | undefined> {
    const row = this.db
      .prepare('SELECT * FROM escrow_sessions WHERE order_id = ?')
      .get(orderId) as Record<string, unknown> | undefined;
    return row ? rowToEscrowSession(row) : undefined;
  }

  async update(orderId: string, updates: Partial<EscrowCheckoutSession>): Promise<void> {
    const current = await this.get(orderId);
    if (!current) return; // unknown orderId is a no-op, matching the in-memory store
    const merged: EscrowCheckoutSession = { ...current, ...updates };
    this.db.prepare(`
      UPDATE escrow_sessions
      SET session_id = ?, payer_address = ?, merchant_address = ?, token_contract_id = ?,
          amount = ?, remaining_amount = ?, requested_timeout_ledgers = ?, network = ?,
          status = ?, created_at = ?, payer_unlock_ledger = ?, contract_id = ?
      WHERE order_id = ?
    `).run(
      merged.sessionId,
      merged.payerAddress,
      merged.merchantAddress,
      merged.tokenContractId,
      merged.amount,
      merged.remainingAmount,
      merged.requestedTimeoutLedgers,
      merged.network,
      merged.status,
      merged.createdAt,
      merged.payerUnlockLedger ?? null,
      merged.contractId,
      orderId,
    );
  }

  async delete(orderId: string): Promise<void> {
    this.db.prepare('DELETE FROM escrow_sessions WHERE order_id = ?').run(orderId);
  }

  /** Close the database connection. */
  close(): void {
    this.db.close();
  }
}

/** Row → EscrowCheckoutSession mapping; amounts stay decimal strings. */
function rowToEscrowSession(row: Record<string, unknown>): EscrowCheckoutSession {
  return {
    sessionId: row['session_id'] as string,
    orderId: row['order_id'] as string,
    payerAddress: row['payer_address'] as string,
    merchantAddress: row['merchant_address'] as string,
    tokenContractId: row['token_contract_id'] as string,
    amount: row['amount'] as string,
    remainingAmount: row['remaining_amount'] as string,
    requestedTimeoutLedgers: row['requested_timeout_ledgers'] as number,
    network: row['network'] as StellarNetwork,
    status: row['status'] as EscrowSessionStatus,
    createdAt: row['created_at'] as string,
    payerUnlockLedger:
      row['payer_unlock_ledger'] === null || row['payer_unlock_ledger'] === undefined
        ? undefined
        : (row['payer_unlock_ledger'] as number),
    contractId: row['contract_id'] as string,
  };
}

// ─── SqliteIdempotencyStore ───────────────────────────────────────────────────

/**
 * SQLite-backed IdempotencyStore.
 *
 * Schema (created automatically on first use):
 *   seen_tx_hashes (
 *     tx_hash TEXT PRIMARY KEY,
 *     seen_at INTEGER  -- Unix milliseconds; NULL for rows inserted before this column existed
 *   )
 *
 * Databases created before `seen_at` was added are migrated in place: a
 * PRAGMA table_info check adds the column with
 *   ALTER TABLE seen_tx_hashes ADD COLUMN seen_at INTEGER
 * when it is missing, leaving every existing row's value as NULL.
 *
 * WAL mode is applied on file databases (see `applyWalPragmas`).
 */
export class SqliteIdempotencyStore implements IdempotencyStore {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    applyWalPragmas(this.db, dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS seen_tx_hashes (
        tx_hash TEXT PRIMARY KEY,
        seen_at INTEGER
      )
    `);
    this.migrateSeenAtColumn();
  }

  /**
   * In-place migration for databases created before seen_at existed.
   * CREATE TABLE IF NOT EXISTS does not alter an existing table, so the column
   * is added explicitly when the pragma reports it missing.
   */
  private migrateSeenAtColumn(): void {
    const columns = this.db
      .prepare('PRAGMA table_info(seen_tx_hashes)')
      .all() as Array<{ name: string }>;
    const hasSeenAt = columns.some((c) => c.name === 'seen_at');
    if (!hasSeenAt) {
      this.db.exec('ALTER TABLE seen_tx_hashes ADD COLUMN seen_at INTEGER');
    }
  }

  async has(txHash: string): Promise<boolean> {
    const row = this.db.prepare('SELECT 1 FROM seen_tx_hashes WHERE tx_hash = ?').get(txHash);
    return row !== undefined;
  }

  async record(txHash: string): Promise<void> {
    this.db
      .prepare('INSERT OR IGNORE INTO seen_tx_hashes (tx_hash, seen_at) VALUES (?, ?)')
      .run(txHash, Date.now());
  }

  /**
   * Remove rows older than `olderThanMs` milliseconds ago and return the
   * count of rows deleted.
   *
   * Only rows with a non-null `seen_at` are eligible. Rows inserted before the
   * `seen_at` column existed (legacy rows with NULL) are kept indefinitely so
   * old entries are never incorrectly re-processed.
   *
   * **Important:** the retention window you pass here must exceed the longest
   * window over which your Horizon cursor might replay transactions. If the
   * cursor is replayed up to 48 hours back, pass at least 48 × 60 × 60 × 1000
   * (172_800_000) ms. Pruning rows that are still within the cursor replay
   * window breaks the idempotency guarantee.
   *
   * Automatic pruning is intentionally not enabled by default. Call this method
   * from a maintenance job or scheduled task at an interval that fits your
   * operational requirements.
   *
   * @param olderThanMs  Delete rows whose `seen_at` is older than this many
   *                     milliseconds ago (i.e. `seen_at < Date.now() - olderThanMs`).
   * @returns            The number of rows deleted.
   */
  prune(olderThanMs: number): number {
    const cutoff = Date.now() - olderThanMs;
    const result = this.db
      .prepare('DELETE FROM seen_tx_hashes WHERE seen_at IS NOT NULL AND seen_at < ?')
      .run(cutoff) as { changes: number };
    return result.changes;
  }

  /** Close the database connection. */
  close(): void {
    this.db.close();
  }
}
