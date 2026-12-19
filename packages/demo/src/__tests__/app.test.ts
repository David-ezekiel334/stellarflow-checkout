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
 */

import request from 'supertest';
import { resolveDemoConfig } from '../config';
import { buildDemoApp } from '../app';
import type { DemoConfig } from '../config';

// ─── Constants ────────────────────────────────────────────────────────────────

const MERCHANT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

/** Minimal valid env that passes resolveDemoConfig */
const MINIMAL_ENV: NodeJS.ProcessEnv = {
  MERCHANT_ADDRESS: MERCHANT,
};

/** Build a minimal resolved config synchronously for use in app tests */
function minimalConfig(overrides: Partial<DemoConfig> = {}): DemoConfig {
  const base = resolveDemoConfig(MINIMAL_ENV);
  return { ...base, ...overrides };
}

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
