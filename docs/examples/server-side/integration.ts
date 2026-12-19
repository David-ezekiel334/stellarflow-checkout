/**
 * integration.ts — Server-side integration example for StellarFlow Checkout
 *
 * Shows how to wire together all the moving parts of @stellarflow/core and
 * @stellarflow/server into a working Express checkout server.  Copy the
 * relevant sections into your own server; the demo server at
 * packages/demo/src/server.ts is the production-quality reference.
 *
 * This file is a compilable example only — it imports from the packages as if
 * they were installed (`@stellarflow/core`, `@stellarflow/server`) and does NOT
 * call app.listen() at module level so the TypeScript compiler can typecheck it
 * without side effects.
 *
 * Run the typecheck:
 *   npx tsc -p docs/examples/server-side/tsconfig.json --noEmit
 */

import 'dotenv/config';
import express from 'express';
import path from 'path';

// ─── @stellarflow/core imports ────────────────────────────────────────────────
//
// HorizonPaymentListener  — subscribes to the Stellar Horizon SSE stream for
//   the merchant address and emits PaymentEvent objects on each confirmation.
// FileCursorStore         — persists the Horizon paging_token to disk so a
//   server restart resumes from where it left off and never silently skips
//   payments that arrived during downtime.
// CoinGeckoPriceSource    — fetches XLM/USDC prices from the CoinGecko free API
//   with a built-in 3-minute TTL cache.  Swap for ReflectorPriceSource to use
//   the on-chain Reflector oracle instead.
// QuoteService            — converts a fiat amount to crypto using the price
//   source, with configurable TTL and USDC peg-drift detection.
// StellarNetwork          — 'testnet' | 'mainnet' — shared type alias.
import {
  HorizonPaymentListener,
  FileCursorStore,
  CoinGeckoPriceSource,
  QuoteService,
  type StellarNetwork,
} from '@stellarflow/core';

// ─── @stellarflow/server imports ─────────────────────────────────────────────
//
// SqliteSessionStore      — SQLite-backed SessionStore that survives restarts.
//   Pass ':memory:' for tests; pass a file path for production.  The same
//   .db file can host both stores without conflict.
// SqliteIdempotencyStore  — SQLite-backed IdempotencyStore for deduplicating
//   Horizon payment events by transaction hash.  Required for production so a
//   server restart doesn't double-credit an order.
// SessionManager          — central coordinator: creates sessions, updates
//   status, fires webhook callbacks.
// PaymentProcessor        — receives PaymentEvents from the Horizon listener,
//   memo-matches them against open sessions, and delegates status updates to
//   SessionManager.
// createCheckoutRouter    — returns an Express router for all five checkout
//   API endpoints (POST /checkout, GET /checkout/:id, POST /checkout/:id/tx,
//   POST /checkout/:id/submit, GET /sessions).
// createHttpWebhookHandler — returns a WebhookHandler that POSTs events to a
//   merchant-configured URL with HMAC-SHA256 request signing.  Every delivery
//   is fire-and-forget — errors are logged but never disrupt SessionManager.
import {
  SqliteSessionStore,
  SqliteIdempotencyStore,
  SessionManager,
  PaymentProcessor,
  createCheckoutRouter,
  createHttpWebhookHandler,
} from '@stellarflow/server';

// ─── Configuration ────────────────────────────────────────────────────────────
//
// In production, every value here comes from environment variables or a secrets
// manager — never hardcode credentials or addresses in source.

const NETWORK = (process.env.STELLAR_NETWORK ?? 'testnet') as StellarNetwork;
const MERCHANT_ADDRESS = process.env.MERCHANT_ADDRESS ?? '';
const PORT = parseInt(process.env.PORT ?? '3000', 10);
const SQLITE_DB_PATH = process.env.SQLITE_DB_PATH ?? './stellarflow.db';
const CURSOR_FILE = process.env.CURSOR_FILE ?? path.resolve(__dirname, './horizon-cursor.txt');
const WEBHOOK_URL = process.env.WEBHOOK_URL;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET;

// ─── Step 1: Session and idempotency stores ───────────────────────────────────
//
// Use SQLite stores so session state and payment deduplication survive server
// restarts.  Both stores can share the same .db file — they use different
// tables internally.
//
// Why not in-memory?  InMemorySessionStore and InMemoryIdempotencyStore ship in
// @stellarflow/server and are fine for tests and local dev, but a restart
// silently loses all pending sessions and re-processes every payment event.
// In production that means double-fulfilment.

const sessionStore = new SqliteSessionStore(SQLITE_DB_PATH);
const idempotencyStore = new SqliteIdempotencyStore(SQLITE_DB_PATH);

// ─── Step 2: Price source and quote service ───────────────────────────────────
//
// CoinGeckoPriceSource uses the free CoinGecko v3 API (no key required) and
// caches prices for 3 minutes by default.  Pass it to QuoteService, which
// handles the fiat → crypto conversion and enforces quote expiry.
//
// To use the on-chain Reflector oracle instead, swap in ReflectorPriceSource
// from @stellarflow/core (requires REFLECTOR_CONTRACT_ID and a Soroban RPC URL).

const priceSource = new CoinGeckoPriceSource();
const quoteService = new QuoteService(priceSource);

// ─── Step 3: Session manager and webhooks ─────────────────────────────────────
//
// SessionManager is the central state machine.  Register webhook handlers with
// onWebhook() before the listener starts so no events are missed.

const sessionManager = new SessionManager(sessionStore);

// Always add a console logger for local visibility.
sessionManager.onWebhook((event) => {
  console.log('[webhook]', event.type, JSON.stringify(event, (_k, v) =>
    typeof v === 'bigint' ? v.toString() : v
  ));
});

// When both WEBHOOK_URL and WEBHOOK_SECRET are configured, also deliver events
// over HTTP with HMAC-SHA256 request signing.  See SECURITY.md for the
// receiving-side verification snippet.
//
// createHttpWebhookHandler returns a fire-and-forget handler: delivery failures
// are logged but never disrupt the session state machine.
if (WEBHOOK_URL && WEBHOOK_SECRET) {
  sessionManager.onWebhook(
    createHttpWebhookHandler({ url: WEBHOOK_URL, secret: WEBHOOK_SECRET })
  );
  console.log(`[webhook] HTTP delivery enabled → ${WEBHOOK_URL}`);
}

// ─── Step 4: Payment processor ────────────────────────────────────────────────
//
// PaymentProcessor ties the Horizon listener to the session manager.  It calls
// matchPayment() on each incoming PaymentEvent, deduplicates by txHash via the
// IdempotencyStore, and delegates all session-state changes to SessionManager.

const paymentProcessor = new PaymentProcessor(sessionManager, {
  idempotencyStore,
});

// ─── Step 5: Horizon listener ─────────────────────────────────────────────────
//
// HorizonPaymentListener opens the Horizon SSE stream for the merchant address.
// FileCursorStore persists the last-seen paging_token to disk so a restart
// resumes from that cursor rather than from 'now', ensuring payments that
// landed during downtime are still processed.
//
// listener.start() is async — it reads the saved cursor before opening the
// stream.  Await it inside an IIFE so the Express server starts after the
// cursor has loaded (avoids a brief gap on startup).

const cursorStore = new FileCursorStore(CURSOR_FILE);

const listener = new HorizonPaymentListener(MERCHANT_ADDRESS, {
  network: NETWORK,
  cursor: 'now',  // used only on the very first start (no saved cursor yet)
  cursorStore,
});

// ─── Step 6: Express app ──────────────────────────────────────────────────────
//
// createCheckoutRouter returns a pre-wired Express router for all five checkout
// endpoints.  Mount it on /api (or any prefix you prefer).

const app = express();
app.use(express.json());

const checkoutRouter = createCheckoutRouter({
  sessionManager,
  quoteService,
  merchantAddress: MERCHANT_ADDRESS,
  network: NETWORK,
  // sessionsApiKey: process.env.SESSIONS_API_KEY,  // uncomment to protect GET /sessions
  // originDomain:  process.env.ORIGIN_DOMAIN,      // uncomment for SEP-0007 origin_domain
});

app.use('/api', checkoutRouter);

// Health check — useful for load-balancer probes and smoke tests.
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', network: NETWORK });
});

// ─── Step 7: Start listener and server ───────────────────────────────────────
//
// Start the Horizon listener inside an async IIFE so we can await cursor
// loading.  The Express server starts in the same IIFE after the listener
// is ready, ensuring there is no gap between cursor-load and stream-open.
//
// app.listen() is intentionally inside the IIFE rather than at module level
// so this file can be imported (or typechecked) without side effects.

(async () => {
  await listener.start(
    async (event) => {
      await paymentProcessor.process(event);
    },
    (err) => {
      console.error('[horizon] error:', err.message);
    },
  );

  console.log(`[horizon] Listening for payments to ${MERCHANT_ADDRESS} on ${NETWORK}`);

  const server = app.listen(PORT, () => {
    console.log(`[server] Listening on http://localhost:${PORT}`);
  });

  // ─── Graceful shutdown ────────────────────────────────────────────────────
  //
  // On SIGTERM / SIGINT:
  //   1. Stop the Horizon SSE stream (listener.stop()).
  //   2. Close the SQLite stores — flushes any pending writes and releases the
  //      file lock so the next process can open the database cleanly.
  //   3. Close the HTTP server and exit.
  //
  // If you are using InMemorySessionStore / InMemoryIdempotencyStore you can
  // skip the .close() calls — in-memory stores have no file descriptor to release.

  function shutdown() {
    listener.stop();
    sessionStore.close();
    idempotencyStore.close();
    server.close(() => process.exit(0));
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
})();

export { app };
