/**
 * server.ts — StellarFlow demo reference storefront
 *
 * Demonstrates the full checkout loop:
 *   1. Customer visits the demo shop page
 *   2. Customer clicks "Pay with Stellar Wallet"
 *   3. POST /api/checkout creates a session + SEP-0007 URI + QR code
 *   4. Widget renders the QR code and deep link
 *   5. Customer pays via their Stellar wallet
 *   6. Horizon listener detects the payment, memo-matches it
 *   7. Session is marked paid, webhook fires (logged to console in demo)
 *   8. Widget polls GET /api/checkout/:orderId and shows success
 *
 * Testnet by default. See .env.example to opt into mainnet.
 *
 * Environment-switched wiring (see .env.example for all options):
 *   SESSION_STORE=memory|sqlite         — default: memory
 *   ESCROW_SESSION_STORE=memory|sqlite  — default: memory; sqlite reuses SQLITE_DB_PATH
 *   PRICE_SOURCE=coingecko|reflector    — default: coingecko
 *   WEBHOOK_URL + WEBHOOK_SECRET        — when both set, adds HTTP delivery alongside console log
 *   ESCROW_DEFAULT_TIMEOUT_LEDGERS      — forwarded to escrow router (see escrow-router.ts)
 */

import 'dotenv/config';
import { FileCursorStore, HorizonPaymentListener } from '@stellarflow/core';
import { resolveDemoConfig } from './config';
import { buildDemoApp } from './app';

// ─── Resolve config ───────────────────────────────────────────────────────────

let config: ReturnType<typeof resolveDemoConfig>;
try {
  config = resolveDemoConfig(process.env);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

// ─── Build app ────────────────────────────────────────────────────────────────

// buildDemoApp constructs exactly one session store, one SessionManager, and one
// PaymentProcessor. We use the returned paymentProcessor directly so the Horizon
// listener writes payment events into the same store and SessionManager that the
// HTTP routes read from — there is no second disconnected store.
const { app, cleanup, paymentProcessor } = buildDemoApp(config);

// ─── Horizon listener ─────────────────────────────────────────────────────────

// FileCursorStore persists the last-seen Horizon paging_token to disk.
// On restart the listener resumes from that cursor instead of 'now', so any
// payments that landed while the server was down are still processed.
const cursorStore = new FileCursorStore(config.cursorFile);

const listener = new HorizonPaymentListener(config.merchantAddress, {
  network: config.network,
  cursor: 'now', // used only on the very first start (no saved cursor yet)
  cursorStore,
});

// start() is async — it reads the saved cursor before opening the stream.
(async () => {
  await listener.start(
    async (event) => {
      console.log(
        `[horizon] payment event: tx=${event.txHash} amount=${event.amount} memo=${JSON.stringify(event.memo)}`,
      );
      await paymentProcessor.process(event);
    },
    (err) => {
      console.error('[horizon] listener error:', err.message);
    },
  );

  console.log(
    `[horizon] Listening for payments to ${config.merchantAddress} on ${config.network}`,
  );
  console.log(`[horizon] Cursor file: ${config.cursorFile}`);
})();

// ─── Start ────────────────────────────────────────────────────────────────────

const server = app.listen(config.port, () => {
  console.log(`
╔══════════════════════════════════════════════════╗
║        StellarFlow Checkout — Demo Server        ║
╠══════════════════════════════════════════════════╣
║  Network:  ${config.network.padEnd(38)}║
║  Merchant: ${config.merchantAddress.slice(0, 38)}  ║
║  Port:     ${String(config.port).padEnd(38)}║
║  URL:      http://localhost:${config.port}${' '.repeat(Math.max(0, 21 - String(config.port).length))}║
╚══════════════════════════════════════════════════╝
  `.trim());
});

// ─── Graceful shutdown ────────────────────────────────────────────────────────

function shutdown(): void {
  // cleanup() clears the sweep interval and closes any SQLite stores that
  // buildDemoApp opened. The listener is stopped separately.
  cleanup();
  listener.stop();
  server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

export { app };
