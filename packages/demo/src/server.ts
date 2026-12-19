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
 *   PRICE_SOURCE=coingecko|reflector    — default: coingecko
 *   WEBHOOK_URL + WEBHOOK_SECRET        — when both set, adds HTTP delivery alongside console log
 *   ESCROW_DEFAULT_TIMEOUT_LEDGERS      — forwarded to escrow router (see escrow-router.ts)
 */

import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { StrKey } from '@stellar/stellar-sdk';
import {
  HorizonPaymentListener,
  FileCursorStore,
  CoinGeckoPriceSource,
  ReflectorPriceSource,
  QuoteService,
  NETWORK_PASSPHRASES,
  type StellarNetwork,
  type PriceSource,
} from '@stellarflow/core';
import {
  InMemorySessionStore,
  SqliteSessionStore,
  SqliteIdempotencyStore,
  SessionManager,
  PaymentProcessor,
  createCheckoutRouter,
  createEscrowRouterFromEnv,
  createHttpWebhookHandler,
} from '@stellarflow/server';

// ─── Config ───────────────────────────────────────────────────────────────────

const NETWORK = (process.env.STELLAR_NETWORK ?? 'testnet') as StellarNetwork;
const MERCHANT_ADDRESS_RAW = process.env.MERCHANT_ADDRESS ?? '';
// Fail fast if the placeholder from .env.example was accidentally used.
const PLACEHOLDER_PREFIX = 'GXXXXXXXXXXXXXXXXXXXX';
if (!MERCHANT_ADDRESS_RAW || MERCHANT_ADDRESS_RAW.startsWith(PLACEHOLDER_PREFIX)) {
  console.error(
    'ERROR: MERCHANT_ADDRESS is not set or is still the placeholder from .env.example.\n' +
    '  Set a real funded Stellar address in packages/demo/.env before starting the server.',
  );
  process.exit(1);
}
const MERCHANT_ADDRESS = MERCHANT_ADDRESS_RAW;
// ─── Soroban escrow configuration guards ─────────────────────────────────────
//
// Fail fast on an ESCROW_CONTRACT_ID that is set but not a valid Stellar
// contract address (C...). Without this check a developer who leaves the
// .env.example placeholder in place (or pastes a truncated / G-prefixed
// address) only discovers the mistake as an opaque Soroban RPC failure at
// request time. Unset is still valid: the escrow routes degrade to 503.
const ESCROW_CONTRACT_ID = process.env.ESCROW_CONTRACT_ID;
if (ESCROW_CONTRACT_ID && !StrKey.isValidContract(ESCROW_CONTRACT_ID)) {
  console.error(
    'ERROR: ESCROW_CONTRACT_ID is set but is not a valid Stellar contract address (C...).\n' +
    `  Got: "${ESCROW_CONTRACT_ID}"\n` +
    '  Deploy the escrow contract (see contracts/escrow/DEPLOY.md) and set its deployed\n' +
    '  contract ID, or unset ESCROW_CONTRACT_ID to leave the escrow routes disabled (503).',
  );
  process.exit(1);
}

// An explicitly configured Soroban RPC endpoint must be HTTPS — unless it is
// an explicit localhost dev endpoint. Escrow submissions carry customer-signed
// transactions, so a plain-HTTP remote endpoint would move them over an
// unencrypted transport. Unset is fine: the escrow router falls back to the
// Stellar network default RPC URL, which is always HTTPS.
const SOROBAN_RPC_URL = process.env.SOROBAN_RPC_URL;
if (ESCROW_CONTRACT_ID && SOROBAN_RPC_URL) {
  const isLocalRpc =
    SOROBAN_RPC_URL.startsWith('http://localhost') ||
    SOROBAN_RPC_URL.startsWith('http://127.0.0.1');
  if (!SOROBAN_RPC_URL.startsWith('https://') && !isLocalRpc) {
    console.warn(
      '⚠  SOROBAN_RPC_URL is set to a non-HTTPS endpoint while escrow is enabled: ' +
      `"${SOROBAN_RPC_URL}". Signed escrow transactions would be sent over an ` +
      'unencrypted transport. Use an https:// endpoint (http://localhost is allowed for local dev).',
    );
  }
}
const PORT = parseInt(process.env.PORT ?? '3000', 10);
// SEP-0007 origin_domain — unset by default.
//
// SEP-0007 requires a wallet that sees an origin_domain parameter to fetch
// https://<origin_domain>/.well-known/stellar.toml and validate the network
// passphrase recorded there before executing the payment. A localhost value
// can never satisfy that lookup, so the parameter is only emitted when an
// operator explicitly configures a real, HTTPS-reachable host here. The demo
// serves the well-known file itself (see the route below) whenever this is set.
const ORIGIN_DOMAIN = process.env.ORIGIN_DOMAIN;
const QUOTE_TTL_MS = parseInt(process.env.QUOTE_TTL_MS ?? '180000', 10);

// Opt-in market-checked USDC quoting (see QuoteServiceOptions.usdcMode).
// 'pegged' (default) keeps USDC at exactly $1.00 with no market lookup — the
// historical behaviour. 'market' prices USDC from the configured price source
// and refuses to quote (PegDriftError → the checkout endpoint's existing 500
// path) when the fetched price deviates from $1.00 by more than the drift
// threshold below.
const QUOTE_USDC_MODE_RAW = process.env.QUOTE_USDC_MODE ?? 'pegged';
if (QUOTE_USDC_MODE_RAW !== 'pegged' && QUOTE_USDC_MODE_RAW !== 'market') {
  console.error('QUOTE_USDC_MODE must be "pegged" or "market"');
  process.exit(1);
}
const QUOTE_USDC_MODE = QUOTE_USDC_MODE_RAW as 'pegged' | 'market';
const QUOTE_USDC_MAX_PEG_DRIFT_RAW = process.env.QUOTE_USDC_MAX_PEG_DRIFT ?? '0.02';
const QUOTE_USDC_MAX_PEG_DRIFT = Number(QUOTE_USDC_MAX_PEG_DRIFT_RAW);
if (!Number.isFinite(QUOTE_USDC_MAX_PEG_DRIFT) || QUOTE_USDC_MAX_PEG_DRIFT <= 0) {
  console.error('QUOTE_USDC_MAX_PEG_DRIFT must be a positive number (dollars, e.g. 0.02)');
  process.exit(1);
}
if (QUOTE_USDC_MODE === 'market') {
  console.log(
    `[quote] USDC market mode enabled (max peg drift $${QUOTE_USDC_MAX_PEG_DRIFT.toFixed(4)})`,
  );
}
// Optional: restrict GET /api/sessions to Bearer token auth.
// Leave unset in local dev to keep the endpoint open.
const SESSIONS_API_KEY = process.env.SESSIONS_API_KEY;
// Optional: restrict CORS to a specific origin (e.g. "https://yourstore.com").
// Defaults to same-origin (false) in production; set to "*" only for local dev.
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? false;

// File used to persist the Horizon cursor across restarts.
// Override via CURSOR_FILE env var; defaults to a file in the project root.
const CURSOR_FILE = process.env.CURSOR_FILE ?? path.resolve(__dirname, '../../horizon-cursor.txt');

if (NETWORK !== 'testnet' && NETWORK !== 'mainnet') {
  console.error('STELLAR_NETWORK must be "testnet" or "mainnet"');
  process.exit(1);
}

if (NETWORK === 'mainnet') {
  console.warn('⚠️  MAINNET MODE — real funds will be transferred!');
}

function isLocalOriginDomain(domain: string): boolean {
  const host = domain.replace(/^https?:\/\//, '').split(':')[0].toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.startsWith('127.');
}

// SEP-0007 origin_domain sanity check: a localhost origin can never be
// resolved by a wallet's stellar.toml lookup, and on mainnet that means the
// wallet will refuse (or worse, be asked to trust) a request that can never
// validate. Warn loudly rather than silently emitting a broken parameter.
if (ORIGIN_DOMAIN && NETWORK === 'mainnet' && isLocalOriginDomain(ORIGIN_DOMAIN)) {
  console.warn(
    '⚠️  ORIGIN_DOMAIN is set to a localhost address while STELLAR_NETWORK=mainnet. ' +
    'SEP-0007 wallets validate origin_domain by fetching ' +
    'https://<origin-domain>/.well-known/stellar.toml, which a localhost value can ' +
    'never satisfy. Set ORIGIN_DOMAIN to your public HTTPS host or unset it to omit ' +
    'the parameter entirely.',
  );
}

// ─── Session store selection (SESSION_STORE=memory|sqlite) ────────────────────

const SESSION_STORE_MODE = process.env.SESSION_STORE ?? 'memory';
const SQLITE_DB_PATH = process.env.SQLITE_DB_PATH ?? './stellarflow-sessions.db';

let sessionStore: InMemorySessionStore | SqliteSessionStore;
let sqliteIdempotencyStore: SqliteIdempotencyStore | undefined;

if (SESSION_STORE_MODE === 'sqlite') {
  sessionStore = new SqliteSessionStore(SQLITE_DB_PATH);
  sqliteIdempotencyStore = new SqliteIdempotencyStore(SQLITE_DB_PATH);
  console.log(`[store] Session store: SQLite (${SQLITE_DB_PATH})`);
  console.log('[store] Idempotency store: SQLite (shared db)');
} else {
  sessionStore = new InMemorySessionStore();
  console.log('[store] Session store: in-memory (default)');
}

// ─── Price source selection (PRICE_SOURCE=coingecko|reflector) ────────────────

const PRICE_SOURCE_MODE = process.env.PRICE_SOURCE ?? 'coingecko';

let priceSource: PriceSource;

if (PRICE_SOURCE_MODE === 'reflector') {
  const reflectorContractId = process.env.REFLECTOR_CONTRACT_ID;
  if (!reflectorContractId) {
    console.error(
      'ERROR: PRICE_SOURCE=reflector requires REFLECTOR_CONTRACT_ID to be set.\n' +
      '  Set the Reflector oracle contract address in your .env file.',
    );
    process.exit(1);
  }
  const reflectorRpcUrl = process.env.REFLECTOR_RPC_URL ?? process.env.SOROBAN_RPC_URL ?? (
    NETWORK === 'mainnet'
      ? 'https://soroban.stellar.org'
      : 'https://soroban-testnet.stellar.org'
  );
  priceSource = new ReflectorPriceSource({
    contractId: reflectorContractId,
    rpcUrl: reflectorRpcUrl,
    network: NETWORK,
  });
  console.log(`[price] Price source: Reflector (contract: ${reflectorContractId})`);
} else {
  priceSource = new CoinGeckoPriceSource();
  console.log('[price] Price source: CoinGecko (default)');
}

// ─── Dependency wiring ────────────────────────────────────────────────────────

const sessionManager = new SessionManager(sessionStore);

// Console webhook handler: always active (logs all events).
sessionManager.onWebhook((event) => {
  console.log(`[webhook] ${event.type}:`, JSON.stringify(event, (_, v) =>
    typeof v === 'bigint' ? v.toString() : v
  ));
});

// HTTP webhook handler: active when WEBHOOK_URL and WEBHOOK_SECRET are both set.
const WEBHOOK_URL = process.env.WEBHOOK_URL;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET;

if (WEBHOOK_URL && WEBHOOK_SECRET) {
  sessionManager.onWebhook(createHttpWebhookHandler({ url: WEBHOOK_URL, secret: WEBHOOK_SECRET }));
  console.log(`[webhook] HTTP delivery enabled → ${WEBHOOK_URL}`);
} else {
  console.log('[webhook] HTTP delivery disabled (WEBHOOK_URL and WEBHOOK_SECRET not set)');
}

const quoteService = new QuoteService(priceSource, {
  quoteTtlMs: QUOTE_TTL_MS,
  usdcMode: QUOTE_USDC_MODE,
  usdcMaxPegDrift: QUOTE_USDC_MAX_PEG_DRIFT,
});
const paymentProcessor = new PaymentProcessor(
  sessionManager,
  sqliteIdempotencyStore ? { idempotencyStore: sqliteIdempotencyStore } : {},
);

// ─── Horizon listener ─────────────────────────────────────────────────────────

// FileCursorStore persists the last-seen Horizon paging_token to disk.
// On restart the listener resumes from that cursor instead of 'now', so any
// payments that landed while the server was down are still processed.
const cursorStore = new FileCursorStore(CURSOR_FILE);

const listener = new HorizonPaymentListener(MERCHANT_ADDRESS, {
  network: NETWORK,
  cursor: 'now', // used only on the very first start (no saved cursor yet)
  cursorStore,
});

// start() is async — it reads the saved cursor before opening the stream.
// We await it inside an IIFE so the server doesn't open the SSE stream before
// the cursor has been loaded (avoids a brief gap on startup).
(async () => {
  await listener.start(
    async (event) => {
      console.log(`[horizon] payment event: tx=${event.txHash} amount=${event.amount} memo=${JSON.stringify(event.memo)}`);
      await paymentProcessor.process(event);
    },
    (err) => {
      console.error('[horizon] listener error:', err.message);
    },
  );

  console.log(`[horizon] Listening for payments to ${MERCHANT_ADDRESS} on ${NETWORK}`);
  console.log(`[horizon] Cursor file: ${CURSOR_FILE}`);
})();

// ─── Express app ──────────────────────────────────────────────────────────────

const app = express();

// Security headers — helmet with a CSP compatible with the demo's widget and API.
// Mirrors the recommended CSP in SECURITY.md.
const horizonUrl =
  NETWORK === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org';
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        connectSrc: [
          "'self'",
          horizonUrl,
          'https://api.coingecko.com',
          // Stellar Wallets Kit — wallet connection endpoints used by the widget
          'https://albedo.link',
          'https://wallet.xbull.app',
          'https://lobstr.co',
          'https://stellarwalletskit.dev',
        ],
        imgSrc: ["'self'", 'data:', 'https:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        frameAncestors: ["'none'"],
      },
    },
    // Helmet's default Cross-Origin-Opener-Policy is 'same-origin', which closes
    // the browsing context group and breaks popup-based wallet flows (e.g. Albedo,
    // xBull) that open a popup window and communicate back via window.opener.
    // 'same-origin-allow-popups' keeps the COOP protection against cross-origin
    // window attacks while still allowing same-site popup communication.
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  }),
);

// CORS — restrict to configured origin (same-origin by default).
// Set CORS_ORIGIN=* in .env only for local cross-origin development.
app.use(cors({ origin: CORS_ORIGIN }));

// Rate limiting — 60 requests per minute per IP across all API routes.
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
});
app.use('/api', apiLimiter);

app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// API routes — classic Horizon checkout
const checkoutRouter = createCheckoutRouter({
  sessionManager,
  quoteService,
  merchantAddress: MERCHANT_ADDRESS,
  network: NETWORK,
  originDomain: ORIGIN_DOMAIN,
  sessionsApiKey: SESSIONS_API_KEY,
});

app.use('/api', checkoutRouter);

// API routes — Soroban escrow checkout (requires ESCROW_CONTRACT_ID env var)
// If not configured, all /api/escrow routes return 503 with a clear message.
const escrowRouter = createEscrowRouterFromEnv(NETWORK, SESSIONS_API_KEY);
app.use('/api', escrowRouter);

// ─── SEP-0007 well-known stellar.toml ─────────────────────────────────────────

// SEP-0007 requires a wallet that receives an origin_domain parameter to fetch
// /.well-known/stellar.toml at that domain and check the NETWORK_PASSPHRASE
// recorded there before executing the payment. The demo emits origin_domain only
// when ORIGIN_DOMAIN is configured, and this route makes the demo itself satisfy
// the lookup for local/manual verification. Built at request time so switching
// STELLAR_NETWORK is reflected without a restart-level constant.
//
// TODO(demo-test-factory): once the demo app wiring is extracted into a testable
// factory (tracked in the demo test-factory issue), assert this route's status,
// content type, and NETWORK_PASSPHRASE line there instead of relying on the
// manual curl verification recorded in CHANGELOG.md.
app.get('/.well-known/stellar.toml', (_req, res) => {
  const orgUrl = ORIGIN_DOMAIN
    ? (ORIGIN_DOMAIN.startsWith('http') ? ORIGIN_DOMAIN : `https://${ORIGIN_DOMAIN}`)
    : `http://localhost:${PORT}`;
  const toml = [
    `NETWORK_PASSPHRASE = "${NETWORK_PASSPHRASES[NETWORK]}"`,
    'VERSION = "0.2.0"',
    '',
    '[DOCUMENTATION]',
    'ORG_NAME = "StellarFlow Demo"',
    `ORG_URL = "${orgUrl}"`,
    '',
  ].join('\n');
  res.type('text/plain; charset=utf-8');
  res.send(toml);
});

// Health check
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    network: NETWORK,
    merchant: MERCHANT_ADDRESS,
    quoteTtlMs: QUOTE_TTL_MS,
    sessionStore: SESSION_STORE_MODE,
    priceSource: PRICE_SOURCE_MODE,
    usdcQuoteMode: QUOTE_USDC_MODE,
  });
});

// ─── Session expiry sweep ─────────────────────────────────────────────────────

// Transition any `submitting` session that has passed its expiresAt to `expired`.
// This handles the case where a customer closes their tab mid-payment and never
// polls again — without this sweep those sessions stay `submitting` forever and
// inflate the active-session count returned by GET /api/sessions.
//
// The sweep intentionally does NOT query Horizon for each txHash. That would
// be N Horizon calls per cycle. The correct approach (tracked separately) is to
// store the txHash at submission time and only query Horizon when it is present.

const SESSION_SWEEP_INTERVAL_MS = parseInt(
  process.env.SESSION_SWEEP_INTERVAL_MS ?? '60000',
  10,
);

const sweepInterval = setInterval(async () => {
  const sessions = await sessionManager.listSessions();
  const now = Date.now();
  for (const s of sessions) {
    if (s.status === 'submitting' && now > s.expiresAt) {
      await sessionManager.updateStatus(s.orderId, 'expired');
    }
  }
}, SESSION_SWEEP_INTERVAL_MS);

console.log(`[sweep] Session expiry sweep enabled (interval: ${SESSION_SWEEP_INTERVAL_MS}ms)`);

// ─── Start ────────────────────────────────────────────────────────────────────

const server = app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════════════╗
║        StellarFlow Checkout — Demo Server        ║
╠══════════════════════════════════════════════════╣
║  Network:  ${NETWORK.padEnd(38)}║
║  Merchant: ${MERCHANT_ADDRESS.slice(0, 38)}  ║
║  Port:     ${String(PORT).padEnd(38)}║
║  URL:      http://localhost:${PORT}${' '.repeat(Math.max(0, 21 - String(PORT).length))}║
╚══════════════════════════════════════════════════╝
  `.trim());
});

// Graceful shutdown — close any open stores alongside the sweep interval.
process.on('SIGTERM', () => {
  clearInterval(sweepInterval);
  listener.stop();
  if (SESSION_STORE_MODE === 'sqlite') {
    (sessionStore as SqliteSessionStore).close();
    sqliteIdempotencyStore?.close();
  }
  server.close(() => process.exit(0));
});
process.on('SIGINT', () => {
  clearInterval(sweepInterval);
  listener.stop();
  if (SESSION_STORE_MODE === 'sqlite') {
    (sessionStore as SqliteSessionStore).close();
    sqliteIdempotencyStore?.close();
  }
  server.close(() => process.exit(0));
});

export { app };
