/**
 * price-quote.test.ts
 */ 

import {
  QuoteService,
  CoinGeckoPriceSource,
  DEFAULT_QUOTE_TTL_MS,
  PegDriftError,
} from '../price-quote';
import type { PriceSource } from '../price-quote';

// ─── Mock price source ─────────────────────────────────────────────────────────

class MockPriceSource implements PriceSource {
  readonly name = 'mock';
  private prices: Record<string, number>;
  public callCount = 0;
  public assetCalls: Record<string, number> = {};

  constructor(prices: Record<string, number> = { XLM: 0.12, USDC: 1.0 }) {
    this.prices = prices;
  }

  async getUsdPrice(assetCode: 'XLM' | 'USDC'): Promise<number> {
    this.callCount++;
    this.assetCalls[assetCode] = (this.assetCalls[assetCode] ?? 0) + 1;
    const price = this.prices[assetCode];
    if (!price) throw new Error(`No mock price for ${assetCode}`);
    return price;
  }

  setPrice(assetCode: string, price: number): void {
    this.prices[assetCode] = price;
  }
}

// ─── QuoteService ─────────────────────────────────────────────────────────────

describe('QuoteService', () => {
  it('generates a valid XLM quote', async () => {
    const source = new MockPriceSource({ XLM: 0.10, USDC: 1.0 });
    const svc = new QuoteService(source);

    const quote = await svc.quote(10.0, 'XLM');

    expect(quote.fiatAmount).toBe(10.0);
    expect(quote.assetCode).toBe('XLM');
    expect(quote.pricePerUnit).toBe(0.10);
    // 10 USD / 0.10 per XLM = 100 XLM
    expect(quote.cryptoAmount).toBe('100.0000000');
    expect(quote.source).toBe('mock');
    expect(quote.fiatCurrency).toBe('USD');
  });

  it('generates a USDC quote at $1.00 exactly', async () => {
    const source = new MockPriceSource({ XLM: 0.12, USDC: 1.0 });
    const svc = new QuoteService(source);

    const quote = await svc.quote(25.50, 'USDC');

    expect(quote.pricePerUnit).toBe(1.0);
    expect(quote.cryptoAmount).toBe('25.5000000');
  });

  it('sets expiresAtMs to now + TTL', async () => {
    const source = new MockPriceSource();
    const svc = new QuoteService(source, { quoteTtlMs: 60_000 });
    const before = Date.now();
    const quote = await svc.quote(10, 'XLM');
    const after = Date.now();

    expect(quote.expiresAtMs).toBeGreaterThanOrEqual(before + 60_000);
    expect(quote.expiresAtMs).toBeLessThanOrEqual(after + 60_000);
  });

  it('uses default TTL of 3 minutes', async () => {
    const source = new MockPriceSource();
    const svc = new QuoteService(source);
    const quote = await svc.quote(10, 'XLM');

    const diff = quote.expiresAtMs - new Date(quote.createdAt).getTime();
    expect(diff).toBe(DEFAULT_QUOTE_TTL_MS);
    expect(DEFAULT_QUOTE_TTL_MS).toBe(3 * 60 * 1000);
  });

  it('caches price within TTL window', async () => {
    const source = new MockPriceSource();
    const svc = new QuoteService(source, { quoteTtlMs: 60_000 });

    await svc.quote(10, 'XLM');
    await svc.quote(20, 'XLM');
    await svc.quote(30, 'XLM');

    // Only one API call should have been made
    expect(source.callCount).toBe(1);
  });

  it('re-fetches price after cache expiry', async () => {
    const source = new MockPriceSource();
    // Very short TTL for testing
    const svc = new QuoteService(source, { quoteTtlMs: 1 });

    await svc.quote(10, 'XLM');
    // Wait for TTL to expire
    await new Promise((r) => setTimeout(r, 5));
    await svc.quote(20, 'XLM');

    expect(source.callCount).toBe(2);
  });

  it('throws for non-positive fiatAmount', async () => {
    const source = new MockPriceSource();
    const svc = new QuoteService(source);

    await expect(svc.quote(0, 'XLM')).rejects.toThrow('fiatAmount must be positive');
    await expect(svc.quote(-5, 'XLM')).rejects.toThrow('fiatAmount must be positive');
  });

  it('isValid() returns true for non-expired quote', async () => {
    const source = new MockPriceSource();
    const svc = new QuoteService(source, { quoteTtlMs: 60_000 });
    const quote = await svc.quote(10, 'XLM');

    expect(svc.isValid(quote, Date.now())).toBe(true);
  });

  it('isValid() returns false for expired quote', async () => {
    const source = new MockPriceSource();
    const svc = new QuoteService(source, { quoteTtlMs: 60_000 });
    const quote = await svc.quote(10, 'XLM');

    // Travel 61 seconds into the future
    expect(svc.isValid(quote, quote.expiresAtMs + 1)).toBe(false);
  });

  it('propagates price source errors', async () => {
    const source: PriceSource = {
      name: 'failing',
      getUsdPrice: async () => { throw new Error('network error'); },
    };
    const svc = new QuoteService(source);

    await expect(svc.quote(10, 'XLM')).rejects.toThrow('network error');
  });
});

// ─── QuoteService — USDC modes and depeg guard ────────────────────────────────

describe('QuoteService USDC modes', () => {
  it('pegged default never calls getUsdPrice for USDC', async () => {
    const source = new MockPriceSource({ XLM: 0.12, USDC: 0.5 });
    const svc = new QuoteService(source);

    const quote = await svc.quote(10.0, 'USDC');

    expect(source.assetCalls['USDC']).toBeUndefined();
    expect(source.callCount).toBe(0);
    expect(quote.pricePerUnit).toBe(1.0);
    expect(quote.cryptoAmount).toBe('10.0000000');
    expect(quote.source).toBe('mock');
  });

  it('market mode quotes USDC from the source USDC price', async () => {
    const source = new MockPriceSource({ XLM: 0.12, USDC: 1.005 });
    const svc = new QuoteService(source, { usdcMode: 'market' });

    const quote = await svc.quote(10.0, 'USDC');

    expect(source.assetCalls['USDC']).toBe(1);
    expect(quote.pricePerUnit).toBe(1.005);
    expect(quote.assetCode).toBe('USDC');
    expect(quote.cryptoAmount).toBe((10.0 / 1.005).toFixed(7));
    expect(quote.source).toBe('mock');
  });

  it('market mode within tolerance quotes from the market price', async () => {
    const source = new MockPriceSource({ XLM: 0.12, USDC: 1.01 });
    const svc = new QuoteService(source, { usdcMode: 'market' });

    const quote = await svc.quote(25.0, 'USDC');

    // |1.01 − 1.00| = 0.01 ≤ default 0.02 drift — quote from the market price.
    expect(quote.pricePerUnit).toBe(1.01);
    expect(quote.cryptoAmount).toBe((25.0 / 1.01).toFixed(7));
  });

  it('market mode throws PegDriftError with the observed price beyond the drift threshold', async () => {
    const source = new MockPriceSource({ XLM: 0.12, USDC: 0.5 });
    const svc = new QuoteService(source, { usdcMode: 'market' });

    await expect(svc.quote(10.0, 'USDC')).rejects.toBeInstanceOf(PegDriftError);

    let caught: PegDriftError | undefined;
    try {
      await svc.quote(10.0, 'USDC');
    } catch (err) {
      caught = err as PegDriftError;
    }
    expect(caught).toBeInstanceOf(PegDriftError);
    expect(caught!.observedPrice).toBe(0.5);
    expect(caught!.maxDrift).toBe(0.02);
    expect(caught!.message).toContain('0.5');
  });

  it('drift threshold is configurable', async () => {
    // Tight threshold: a 1-cent deviation is beyond 0.005 and must throw.
    const tightSource = new MockPriceSource({ XLM: 0.12, USDC: 0.99 });
    const tight = new QuoteService(tightSource, { usdcMode: 'market', usdcMaxPegDrift: 0.005 });
    await expect(tight.quote(10.0, 'USDC')).rejects.toBeInstanceOf(PegDriftError);

    // Loose threshold: the same 1-cent deviation quotes from the market price.
    const looseSource = new MockPriceSource({ XLM: 0.12, USDC: 0.99 });
    const loose = new QuoteService(looseSource, { usdcMode: 'market', usdcMaxPegDrift: 0.05 });
    const quote = await loose.quote(10.0, 'USDC');
    expect(quote.pricePerUnit).toBe(0.99);
    expect(quote.cryptoAmount).toBe((10.0 / 0.99).toFixed(7));
  });

  it('market mode caches the USDC price within the TTL window', async () => {
    const source = new MockPriceSource({ XLM: 0.12, USDC: 1.01 });
    const svc = new QuoteService(source, { usdcMode: 'market', quoteTtlMs: 60_000 });

    await svc.quote(10.0, 'USDC');
    await svc.quote(20.0, 'USDC');

    expect(source.assetCalls['USDC']).toBe(1);
  });

  it('pegged mode ignores a drifting USDC market price', async () => {
    const source = new MockPriceSource({ XLM: 0.12, USDC: 0.5 });
    const svc = new QuoteService(source, { usdcMode: 'pegged', usdcMaxPegDrift: 0.005 });

    // The drift threshold is only consulted in market mode — pegged quoting
    // never reads the source, so a depeg cannot break the default path.
    const quote = await svc.quote(10.0, 'USDC');
    expect(quote.pricePerUnit).toBe(1.0);
    expect(source.assetCalls['USDC']).toBeUndefined();
  });
});

// ─── CoinGeckoPriceSource — USDC market price ─────────────────────────────────

describe('CoinGeckoPriceSource', () => {
  it('fetches the USDC market price from the usd-coin endpoint', async () => {
    const source = new CoinGeckoPriceSource();

    // Stub global fetch — no network call leaves the test process.
    const originalFetch = globalThis.fetch;
    const fetchMock = jest.fn(async (_url: unknown) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ 'usd-coin': { usd: 1.02 } }),
    }));
    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;

    try {
      const price = await source.getUsdPrice('USDC');
      expect(price).toBe(1.02);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain('ids=usd-coin');
    } finally {
      (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
    }
  });

  it('throws when CoinGecko returns no USDC price', async () => {
    const source = new CoinGeckoPriceSource();

    const originalFetch = globalThis.fetch;
    const fetchMock = jest.fn(async (_url: unknown) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ 'usd-coin': {} }),
    }));
    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;

    try {
      await expect(source.getUsdPrice('USDC')).rejects.toThrow('unexpected payload');
    } finally {
      (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
    }
  });
});
