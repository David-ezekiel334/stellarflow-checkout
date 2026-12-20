/**
 * app.ts — Express app factory for the StellarFlow demo server
 *
 * Exports `buildDemoApp(config, deps?)` which constructs and returns the
 * fully wired Express app without starting any HTTP listener or Horizon
 * listener.  Call `app.listen(...)` and start the Horizon listener from
 * `server.ts` (or from a test) instead.
 *
 * The optional `deps` argument lets tests inject mock stores, price sources,
 * and tighter rate-limiter settings without touching `process.env`.
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'path';
import {
  CoinGeckoPriceSource,
  ReflectorPriceSource,
  QuoteService,
  NETWORK_PASSPHRASES,
  type PriceSource,
} from '@stellarflow/core';
import {
  InMemorySessionStore,
  SqliteSessionStore,
  SqliteIdempotencyStore,
  InMemoryEscrowSessionStore,
  SqliteEscrowSessionStore,
  SessionManager,
  PaymentProcessor,
  createCheckoutRouter,
  createEscrowRouterFromEnv,
  createHttpWebhookHandler,
} from '@stellarflow/server';
import type { DemoConfig } from './config';

// ─── DemoAppDeps ──────────────────────────────────────────────────────────────

/**
 * Optional dependencies that can be injected for testing.
 * Any dep that is omitted is constructed from `config`.
 */
export interface DemoAppDeps {
  /** Override the session store (e.g. a fresh InMemorySessionStore in tests) */
  sessionStore?: InMemorySessionStore | SqliteSessionStore;
  /**
   * Override the escrow checkout session store (in-memory or SQLite).
   * Injected tests keep ownership of the instance, including close().
   */
  escrowSessionStore?: InMemoryEscrowSessionStore | SqliteEscrowSessionStore;
  /** Override the price source (e.g. a mock in tests) */
  priceSource?: PriceSource;
  /** Override express-rate-limit settings (e.g. max: 2 to trigger 429 quickly) */
  limiterConfig?: {
    max: number;
    windowMs: number;
  };
}

// ─── DemoApp return type ──────────────────────────────────────────────────────

export interface DemoApp {
  /** The configured Express application */
  app: express.Express;
  /** Call to clear the sweep interval (and optionally close SQLite stores) */
  cleanup: () => void;
  /** The SessionManager wired into the checkout and escrow routers */
  sessionManager: SessionManager;
  /** The PaymentProcessor wired to sessionManager — pass to the Horizon listener */
  paymentProcessor: PaymentProcessor;
}

// ─── buildDemoApp ─────────────────────────────────────────────────────────────

/**
 * Construct the demo Express app from a resolved `DemoConfig`.
 *
 * Does NOT:
 *   - start an HTTP listener
 *   - start the Horizon listener
 *   - read `process.env` (config is already resolved)
 *
 * Returns `{ app, cleanup }`. Call `cleanup()` when the server shuts down
 * or after each test to clear the sweep interval and close any open stores.
 */
export function buildDemoApp(config: DemoConfig, deps: DemoAppDeps = {}): DemoApp {
  // ─── Session store ──────────────────────────────────────────────────────────

  let sessionStore: InMemorySessionStore | SqliteSessionStore;
  let sqliteIdempotencyStore: SqliteIdempotencyStore | undefined;

  if (deps.sessionStore) {
    sessionStore = deps.sessionStore;
  } else if (config.sessionStore === 'sqlite') {
    sessionStore = new SqliteSessionStore(config.sqliteDbPath);
    sqliteIdempotencyStore = new SqliteIdempotencyStore(config.sqliteDbPath);
    console.log(`[store] Session store: SQLite (${config.sqliteDbPath})`);
    console.log('[store] Idempotency store: SQLite (shared db)');
  } else {
    sessionStore = new InMemorySessionStore();
    console.log('[store] Session store: in-memory (default)');
  }

  // ─── Escrow checkout session store ────────────────────────────────────────

  // The escrow router keeps its own store instance so the classic and escrow
  // flows stay independently configurable (SESSION_STORE vs
  // ESCROW_SESSION_STORE). SQLite reuses the same database file. The
  // in-flight submit guard stays in router memory on purpose: it only needs
  // to cover concurrent requests within one process.
  let escrowSessionStore: InMemoryEscrowSessionStore | SqliteEscrowSessionStore;

  if (deps.escrowSessionStore) {
    escrowSessionStore = deps.escrowSessionStore;
  } else if (config.escrowSessionStore === 'sqlite') {
    escrowSessionStore = new SqliteEscrowSessionStore(config.sqliteDbPath);
    console.log(`[store] Escrow session store: SQLite (${config.sqliteDbPath})`);
  } else {
    escrowSessionStore = new InMemoryEscrowSessionStore();
    console.log('[store] Escrow session store: in-memory (default)');
  }

  // ─── Price source ───────────────────────────────────────────────────────────

  let priceSource: PriceSource;

  if (deps.priceSource) {
    priceSource = deps.priceSource;
  } else if (config.priceSource === 'reflector') {
    priceSource = new ReflectorPriceSource({
      contractId: config.reflectorContractId!,
      rpcUrl: config.reflectorRpcUrl!,
      network: config.network,
    });
    console.log(`[price] Price source: Reflector (contract: ${config.reflectorContractId})`);
  } else {
    priceSource = new CoinGeckoPriceSource();
    console.log('[price] Price source: CoinGecko (default)');
  }

  // ─── Dependency wiring ──────────────────────────────────────────────────────

  const sessionManager = new SessionManager(sessionStore);

  // Console webhook handler: always active.
  sessionManager.onWebhook((event) => {
    console.log(`[webhook] ${event.type}:`, JSON.stringify(event, (_, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    ));
  });

  // HTTP webhook handler: active when both URL and secret are set.
  if (config.webhookUrl && config.webhookSecret) {
    sessionManager.onWebhook(
      createHttpWebhookHandler({ url: config.webhookUrl, secret: config.webhookSecret }),
    );
    console.log(`[webhook] HTTP delivery enabled → ${config.webhookUrl}`);
  } else {
    console.log('[webhook] HTTP delivery disabled (WEBHOOK_URL and WEBHOOK_SECRET not set)');
  }

  const quoteService = new QuoteService(priceSource, {
    quoteTtlMs: config.quoteTtlMs,
    usdcMode: config.usdcMode,
    usdcMaxPegDrift: config.usdcMaxPegDrift,
  });

  const paymentProcessor = new PaymentProcessor(
    sessionManager,
    sqliteIdempotencyStore ? { idempotencyStore: sqliteIdempotencyStore } : {},
  );

  // ─── Express app ────────────────────────────────────────────────────────────

  const app = express();

  // Security headers — CSP compatible with the demo widget and API.
  const horizonUrl =
    config.network === 'mainnet'
      ? 'https://horizon.stellar.org'
      : 'https://horizon-testnet.stellar.org';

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
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    }),
  );

  // CORS
  app.use(cors({ origin: config.corsOrigin }));

  // Rate limiting
  const limiterOpts = deps.limiterConfig ?? { max: 60, windowMs: 60 * 1000 };
  const apiLimiter = rateLimit({
    windowMs: limiterOpts.windowMs,
    max: limiterOpts.max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later.' },
  });
  app.use('/api', apiLimiter);

  app.use(express.json());
  app.use(express.static(path.join(__dirname, '../public')));

  // Classic Horizon checkout router
  const checkoutRouter = createCheckoutRouter({
    sessionManager,
    quoteService,
    merchantAddress: config.merchantAddress,
    network: config.network,
    originDomain: config.originDomain,
    sessionsApiKey: config.sessionsApiKey,
  });
  app.use('/api', checkoutRouter);

  // Soroban escrow router — the store instance is passed in so this app owns
  // its lifecycle (including close() on cleanup) regardless of backend.
  const escrowRouter = createEscrowRouterFromEnv(config.network, {
    sessionStore: escrowSessionStore,
  });
  app.use('/api', escrowRouter);

  // ─── SEP-0007 well-known stellar.toml ───────────────────────────────────────

  app.get('/.well-known/stellar.toml', (_req, res) => {
    const orgUrl = config.originDomain
      ? (config.originDomain.startsWith('http')
        ? config.originDomain
        : `https://${config.originDomain}`)
      : `http://localhost:${config.port}`;
    const toml = [
      `NETWORK_PASSPHRASE = "${NETWORK_PASSPHRASES[config.network]}"`,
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

  // ─── Health check ────────────────────────────────────────────────────────────

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      network: config.network,
      merchant: config.merchantAddress,
      quoteTtlMs: config.quoteTtlMs,
      sessionStore: config.sessionStore,
      escrowSessionStore: config.escrowSessionStore,
      priceSource: config.priceSource,
      usdcQuoteMode: config.usdcMode,
    });
  });

  // ─── Session expiry sweep ───────────────────────────────────────────────────

  const sweepInterval = setInterval(async () => {
    const now = Date.now();
    // Only fetch sessions that are still expirable (pending or submitting) and
    // whose quote window has already closed. The status index makes this query
    // cheap even when the table has many paid/expired rows.
    const expirable = await sessionManager.listSessionsByStatus(
      ['pending', 'submitting'],
      { expiredBefore: now },
    );
    for (const s of expirable) {
      // markExpired uses transitionStatus internally, so the quote.expired
      // webhook fires exactly once even when both the sweep and a concurrent
      // GET call race on the same session.
      await sessionManager.markExpired(s.orderId);
    }
  }, config.sessionSweepIntervalMs);

  console.log(
    `[sweep] Session expiry sweep enabled (interval: ${config.sessionSweepIntervalMs}ms)`,
  );

  // ─── Cleanup ─────────────────────────────────────────────────────────────────

  function cleanup(): void {
    clearInterval(sweepInterval);
    if (config.sessionStore === 'sqlite' && !deps.sessionStore) {
      (sessionStore as SqliteSessionStore).close();
      sqliteIdempotencyStore?.close();
    }
    // Close the escrow store only when this app created it; injected stores
    // (tests) keep ownership.
    if (config.escrowSessionStore === 'sqlite' && !deps.escrowSessionStore) {
      (escrowSessionStore as SqliteEscrowSessionStore).close();
    }
  }

  return { app, cleanup, sessionManager, paymentProcessor };
}
