/**
 * app.test.ts — unit and integration tests for resolveDemoConfig and buildDemoApp
 *
 * Tests:
 *   resolveDemoConfig:
 *     - throws when MERCHANT_ADDRESS is missing
 *     - throws when MERCHANT_ADDRESS is the placeholder
 *     - throws when STELLAR_NETWORK is invalid
 *     - resolves defaults for port, TTL, sweep interval
 *
 *   buildDemoApp (supertest):
 *     - GET /health returns status ok with network/merchant/quoteTtlMs
 *     - Rate limiting: third request returns 429
 *     - CORS: no origin → no Access-Control-Allow-Origin
 *     - CORS: configured origin → correct ACAO header on preflight
 *     - CSP: Content-Security-Policy includes horizon and albedo
 *
 *   buildDemoApp (single-instance guarantee — issue #158):
 *     - exactly one session store, one SessionManager, one PaymentProcessor
 *     - POST /api/checkout creates a session, paymentProcessor.process marks it paid,
 *       and GET /api/checkout/:id reports paid (InMemorySessionStore)
 *     - same test with SESSION_STORE=sqlite (:memory: path)
 *     - a registered webhook handler fires exactly once for payment.confirmed
 */

import request from 'supertest';
import { resolveDemoConfig } from '../config';
import { buildDemoApp } from '../app';
import {
  InMemorySessionStore,
  InMemoryEscrowSessionStore,
  SqliteEscrowSessionStore,
} from '@stellarflow/server';
import type { DemoConfig } from '../config';
import type { PaymentEvent } from '@stellarflow/core';
import type { PriceSource } from '@stellarflow/core';

// ─── Constants ────────────────────────────────────────────────────────────────

const MERCHANT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const PAYER    = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGZILZPG2EP7GAXNBTZKU6';

/** Minimal valid env that passes resolveDemoConfig */
const MINIMAL_ENV: NodeJS.ProcessEnv = {
  MERCHANT_ADDRESS: MERCHANT,
};

/** Build a minimal resolved config synchronously for use in app tests */
function minimalConfig(overrides: Partial<DemoConfig> = {}): DemoConfig {
  const base = resolveDemoConfig(MINIMAL_ENV);
  return { ...base, ...overrides };
}

/** A mock PriceSource that always returns $0.10/XLM so amounts are predictable */
const mockPriceSource: PriceSource = {
  name: 'mock',
  getUsdPrice: async (_asset: string) => 0.1,
};

// ─── resolveDemoConfig unit tests ─────────────────────────────────────────────

describe('resolveDemoConfig', () => {
  test('throws when MERCHANT_ADDRESS is missing', () => {
    expect(() => resolveDemoConfig({})).toThrow(
      'MERCHANT_ADDRESS is not set or is still the placeholder',
    );
  });

  test('throws when MERCHANT_ADDRESS is the placeholder', () => {
    expect(() =>
      resolveDemoConfig({ MERCHANT_ADDRESS: 'GXXXXXXXXXXXXXXXXXXXXsomething' }),
    ).toThrow('MERCHANT_ADDRESS is not set or is still the placeholder');
  });

  test('throws when STELLAR_NETWORK is invalid', () => {
    expect(() =>
      resolveDemoConfig({ MERCHANT_ADDRESS: MERCHANT, STELLAR_NETWORK: 'regtest' }),
    ).toThrow('STELLAR_NETWORK must be "testnet" or "mainnet"');
  });

  test('resolves defaults for port, TTL, sweep interval', () => {
    const cfg = resolveDemoConfig(MINIMAL_ENV);
    expect(cfg.port).toBe(3000);
    expect(cfg.quoteTtlMs).toBe(180000);
    expect(cfg.sessionSweepIntervalMs).toBe(60000);
    expect(cfg.network).toBe('testnet');
    expect(cfg.merchantAddress).toBe(MERCHANT);
  });

  test('escrowSessionStore defaults to memory, parses sqlite, and coerces anything else', () => {
    expect(resolveDemoConfig(MINIMAL_ENV).escrowSessionStore).toBe('memory');
    expect(
      resolveDemoConfig({ ...MINIMAL_ENV, ESCROW_SESSION_STORE: 'sqlite' }).escrowSessionStore,
    ).toBe('sqlite');
    // Mirrors the SESSION_STORE coercion: unknown values fall back to memory
    // rather than exiting, so a typo never takes the server down.
    expect(
      resolveDemoConfig({ ...MINIMAL_ENV, ESCROW_SESSION_STORE: 'redis' }).escrowSessionStore,
    ).toBe('memory');
  });
});

// ─── buildDemoApp supertest tests ─────────────────────────────────────────────

describe('buildDemoApp', () => {
  // Store cleanup functions to call after each test
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
  });

  function buildApp(overrides: Partial<DemoConfig> = {}, deps = {}) {
    const { app, cleanup } = buildDemoApp(minimalConfig(overrides), deps);
    cleanups.push(cleanup);
    return app;
  }

  // ─── GET /health ────────────────────────────────────────────────────────────

  test('GET /health returns status ok with network/merchant/quoteTtlMs', async () => {
    const app = buildApp();
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.network).toBe('testnet');
    expect(res.body.merchant).toBe(MERCHANT);
    expect(res.body.quoteTtlMs).toBe(180000);
  });

  // ─── Rate limiting ──────────────────────────────────────────────────────────

  test('third request to /api returns 429 with injected limiterConfig', async () => {
    const app = buildApp({}, { limiterConfig: { max: 2, windowMs: 60000 } });

    const res1 = await request(app).post('/api/checkout').send({});
    const res2 = await request(app).post('/api/checkout').send({});
    const res3 = await request(app).post('/api/checkout').send({});

    // First two may be 400/422 (missing body) but must not be 429
    expect(res1.status).not.toBe(429);
    expect(res2.status).not.toBe(429);

    // Third must be rate-limited
    expect(res3.status).toBe(429);
    expect(res3.body).toEqual({ error: 'Too many requests, please try again later.' });

    // Standard rate-limit response headers must be present
    expect(res3.headers['ratelimit-limit']).toBeDefined();
    expect(res3.headers['ratelimit-remaining']).toBeDefined();
  });

  // ─── CORS: no configured origin ─────────────────────────────────────────────

  test('GET /api/network with no origin configured has no Access-Control-Allow-Origin', async () => {
    const app = buildApp({ corsOrigin: false });
    const res = await request(app).get('/api/network');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  // ─── CORS: configured origin ────────────────────────────────────────────────

  test('OPTIONS preflight with corsOrigin set returns correct ACAO header', async () => {
    const app = buildApp({ corsOrigin: 'https://shop.example.com' });
    const res = await request(app)
      .options('/api/network')
      .set('Origin', 'https://shop.example.com')
      .set('Access-Control-Request-Method', 'GET');
    expect(res.headers['access-control-allow-origin']).toBe('https://shop.example.com');
  });

  // ─── CSP ────────────────────────────────────────────────────────────────────

  test('GET / response includes CSP with horizon-testnet.stellar.org and albedo.link', async () => {
    const app = buildApp();
    const res = await request(app).get('/');
    // Static files route returns 200 for /; CSP header always present from helmet
    const csp = res.headers['content-security-policy'];
    expect(csp).toBeDefined();
    expect(csp).toContain('horizon-testnet.stellar.org');
    expect(csp).toContain('albedo.link');
  });
});

// ─── Single-instance guarantee (issue #158) ───────────────────────────────────

describe('buildDemoApp single-instance session wiring', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
  });

  /**
   * Core helper: build the app, create a session via POST /api/checkout,
   * feed a matching PaymentEvent to the returned paymentProcessor, and assert
   * that GET /api/checkout/:id reports "paid" — proving the Horizon listener's
   * paymentProcessor writes into the same store that the HTTP routes read from.
   */
  async function runSingleInstanceTest(overrides: Partial<DemoConfig> = {}, deps = {}) {
    const { app, cleanup, paymentProcessor, sessionManager } = buildDemoApp(
      { ...minimalConfig(), ...overrides },
      { priceSource: mockPriceSource, ...deps },
    );
    cleanups.push(cleanup);

    // 1. Create a session
    const createRes = await request(app)
      .post('/api/checkout')
      .send({ fiatAmount: 1.00, assetCode: 'XLM', label: 'Test order' });
    expect(createRes.status).toBe(201);
    const { orderId, sessionToken } = createRes.body as { orderId: string; sessionToken: string };
    expect(typeof orderId).toBe('string');
    const cryptoAmount = (createRes.body.quote as { cryptoAmount: string }).cryptoAmount;

    // 2. Build a matching PaymentEvent (memo id = orderId as bigint)
    const event: PaymentEvent = {
      txHash: 'aabbcc'.padEnd(64, '0'),
      from: PAYER,
      to: MERCHANT,
      amount: cryptoAmount,
      asset: { code: 'XLM' },
      memo: { type: 'id', value: BigInt(orderId) },
      createdAt: Math.floor(Date.now() / 1000),
    };

    // 3. Process through the returned paymentProcessor (same instance as the router uses)
    await paymentProcessor.process(event);

    // 4. GET /api/checkout/:id must report paid
    const statusRes = await request(app)
      .get(`/api/checkout/${orderId}`)
      .set('X-StellarFlow-Session-Token', sessionToken);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.status).toBe('paid');

    return { sessionManager };
  }

  test(
    'POST /api/checkout creates a session; paymentProcessor.process marks it paid; GET reports paid (InMemorySessionStore)',
    async () => {
      const store = new InMemorySessionStore();
      await runSingleInstanceTest({}, { sessionStore: store });
    },
  );

  test(
    'same test passes with SESSION_STORE=sqlite and :memory: path',
    async () => {
      await runSingleInstanceTest({ sessionStore: 'sqlite', sqliteDbPath: ':memory:' });
    },
  );

  // ─── ESCROW_SESSION_STORE wiring (#176) ─────────────────────────────────────

  test(
    'ESCROW_SESSION_STORE=sqlite builds a SqliteEscrowSessionStore into the escrow router and reports it on /health',
    async () => {
      const { app, cleanup } = buildDemoApp(
        minimalConfig({ escrowSessionStore: 'sqlite', sqliteDbPath: ':memory:' }),
        { priceSource: mockPriceSource },
      );
      cleanups.push(cleanup);
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.sessionStore).toBe('memory');
      expect(res.body.escrowSessionStore).toBe('sqlite');
    },
  );

  test(
    'an injected escrow session store is used as-is and stays usable after cleanup',
    async () => {
      const injected = new InMemoryEscrowSessionStore();
      const { app, cleanup } = buildDemoApp(minimalConfig({}), {
        priceSource: mockPriceSource,
        escrowSessionStore: injected,
      });
      cleanups.push(cleanup);

      const healthRes = await request(app).get('/health');
      expect(healthRes.status).toBe(200);

      // cleanup() closes only stores the app created itself — the injected
      // instance must survive it (the test owns its lifecycle).
      cleanup();
      const session = await injected.create({
        payerAddress: PAYER,
        merchantAddress: MERCHANT,
        tokenContractId: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
        amount: '100',
        requestedTimeoutLedgers: 0,
        network: 'testnet',
        contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
      });
      expect((await injected.get(session.orderId))?.status).toBe('pending');
      await injected.delete(session.orderId);
    },
  );

  test(
    'SqliteEscrowSessionStore is exported and closable from the demo package graph',
    () => {
      const store = new SqliteEscrowSessionStore(':memory:');
      store.close();
      expect(typeof store.close).toBe('function');
    },
  );

  test(
    'a registered webhook handler fires exactly once with payment.confirmed',
    async () => {
      const store = new InMemorySessionStore();
      const { app, cleanup, paymentProcessor, sessionManager } = buildDemoApp(
        { ...minimalConfig() },
        { priceSource: mockPriceSource, sessionStore: store },
      );
      cleanups.push(cleanup);

      const webhookCalls: string[] = [];
      sessionManager.onWebhook((event) => {
        webhookCalls.push(event.type);
      });

      // Create session
      const createRes = await request(app)
        .post('/api/checkout')
        .send({ fiatAmount: 1.00, assetCode: 'XLM', label: 'Test order' });
      expect(createRes.status).toBe(201);
      const { orderId } = createRes.body as { orderId: string };
      const cryptoAmount = (createRes.body.quote as { cryptoAmount: string }).cryptoAmount;

      const event: PaymentEvent = {
        txHash: 'ddee'.padEnd(64, '0'),
        from: PAYER,
        to: MERCHANT,
        amount: cryptoAmount,
        asset: { code: 'XLM' },
        memo: { type: 'id', value: BigInt(orderId) },
        createdAt: Math.floor(Date.now() / 1000),
      };

      await paymentProcessor.process(event);

      // Exactly one payment.confirmed from the registered handler
      const confirmed = webhookCalls.filter((t) => t === 'payment.confirmed');
      expect(confirmed).toHaveLength(1);
    },
  );
});
