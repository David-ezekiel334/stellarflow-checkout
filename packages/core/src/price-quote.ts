/** 
 * price-quote.ts
 *
 * Price quoting interface + CoinGecko v3 adapter.
 *
 * Design decisions:
 *
 *   Source: CoinGecko free API for v1. The PriceSource interface makes it
 *   trivially swappable for an on-chain oracle (e.g. Reflector on Soroban)
 *   without touching any caller code.
 *
 *   Expiry window: 3 minutes (180 seconds). Rationale:
 *     - XLM spot price can move 1–5% in minutes during volatile periods.
 *     - 3 min gives a user enough time to approve the wallet transaction.
 *     - The Stellar network confirms in ~5 s, so we're not waiting on-chain.
 *     - After expiry, a new quote is issued with the current price.
 *   Merchants can override DEFAULT_QUOTE_TTL_MS via config.
 *
 *   USDC stability: two modes, selected by QuoteServiceOptions.usdcMode.
 *     - 'pegged' (default): USDC is treated as $1.00 USD exactly and the
 *       price source is never called for USDC. This avoids CoinGecko rate
 *       limits for the common case and is byte-for-byte the historical
 *       behaviour of this package.
 *     - 'market': the service asks the configured PriceSource for the USDC
 *       price (cached under the same TTL rule as XLM) and quotes from it.
 *       Both shipped sources return a real market price for USDC when asked
 *       (CoinGecko via the usd-coin id; Reflector short-circuits at $1.00 for
 *       a regulated stablecoin), so the guard below applies identically to
 *       whichever source is wired in.
 *
 *   Depeg guard (market mode only): if the fetched USDC price deviates from
 *   $1.00 by more than QuoteServiceOptions.usdcMaxPegDrift (default $0.02,
 *   i.e. two cents) in either direction, quote() throws PegDriftError
 *   carrying the observed price rather than quoting a cryptoAmount that no
 *   longer matches the fiat amount. Callers fail through their existing error
 *   path — the checkout endpoint answers 500 and the widget shows its error
 *   modal — instead of quoting a wrong amount that the payment validator
 *   would then demand exactly.
 */

export const DEFAULT_QUOTE_TTL_MS = 3 * 60 * 1000; // 3 minutes

/** Default maximum tolerated |USDC market price − $1.00| before quoting fails. */
export const DEFAULT_USDC_MAX_PEG_DRIFT = 0.02;

// ─── Interface ────────────────────────────────────────────────────────────────

/**
 * A price source provides the current USD price of a crypto asset.
 * Implement this interface to swap in a different oracle.
 */
export interface PriceSource {
  readonly name: string;
  /**
   * Return the current price of `assetCode` in USD.
   * Throws if the price cannot be fetched.
   */
  getUsdPrice(assetCode: 'XLM' | 'USDC'): Promise<number>;
}

// ─── Quote types ──────────────────────────────────────────────────────────────

export interface PriceQuote {
  /** ISO-8601 creation time */
  createdAt: string;
  /** ISO-8601 expiry time */
  expiresAt: string;
  /** Expiry as UNIX milliseconds (for numeric comparison) */
  expiresAtMs: number;
  /** The fiat amount the merchant wants to receive */
  fiatAmount: number;
  /** Fiat currency code (only USD supported in v1) */
  fiatCurrency: 'USD';
  /** The crypto asset the customer will send */
  assetCode: 'XLM' | 'USDC';
  /** USD price per unit of the asset at quote time */
  pricePerUnit: number;
  /** The exact crypto amount the customer must send (7dp string) */
  cryptoAmount: string;
  /** Name of the price source used */
  source: string;
}

// ─── CoinGecko adapter ────────────────────────────────────────────────────────

const COINGECKO_IDS: Record<'XLM' | 'USDC', string> = {
  XLM: 'stellar',
  USDC: 'usd-coin',
};

/**
 * CoinGecko free-tier price source.
 * Rate limit: 10–30 req/min. Quote results should be cached by QuoteService.
 */
export class CoinGeckoPriceSource implements PriceSource {
  readonly name = 'CoinGecko (free tier)';

  private readonly baseUrl: string;

  constructor(baseUrl = 'https://api.coingecko.com/api/v3') {
    this.baseUrl = baseUrl;
  }

  async getUsdPrice(assetCode: 'XLM' | 'USDC'): Promise<number> {
    const id = COINGECKO_IDS[assetCode];
    const url = `${this.baseUrl}/simple/price?ids=${id}&vs_currencies=usd`;

    // Use dynamic import to avoid bundling issues in environments that provide
    // a global fetch (Node 18+). Falls back to node-fetch.
    const fetchFn: typeof fetch =
      typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : (await import('node-fetch')).default as unknown as typeof fetch;

    const res = await fetchFn(url, {
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) {
      throw new Error(`CoinGecko HTTP ${res.status}: ${res.statusText}`);
    }

    const json = (await res.json()) as Record<string, { usd?: number }>;
    const price = json[id]?.usd;
    if (typeof price !== 'number' || price <= 0) {
      throw new Error(`CoinGecko returned unexpected payload for ${assetCode}: ${JSON.stringify(json)}`);
    }
    return price;
  }
}

// ─── Quote service ────────────────────────────────────────────────────────────

export interface QuoteServiceOptions {
  /** TTL for quotes in milliseconds. Default: DEFAULT_QUOTE_TTL_MS (3 min) */
  quoteTtlMs?: number;
  /**
   * USDC pricing mode. Default: 'pegged' — USDC quotes at exactly $1.00 and
   * the price source is never called for USDC. 'market' prices USDC from the
   * configured PriceSource (same TTL cache as XLM) and applies the depeg
   * guard below.
   */
  usdcMode?: 'pegged' | 'market';
  /**
   * Maximum tolerated |USDC market price − $1.00| in USD before market-mode
   * quoting fails with PegDriftError. Default: DEFAULT_USDC_MAX_PEG_DRIFT
   * ($0.02).
   */
  usdcMaxPegDrift?: number;
}

/**
 * Thrown in market mode when the fetched USDC price deviates from $1.00 by more
 * than the configured usdcMaxPegDrift. Carries the observed price so callers
 * can surface it (logs, error UI) without parsing the message.
 */
export class PegDriftError extends Error {
  readonly observedPrice: number;
  readonly maxDrift: number;

  constructor(observedPrice: number, maxDrift: number) {
    super(
      `USDC price ${observedPrice} deviates from the $1.00 peg by more than the ` +
        `allowed drift of ${maxDrift}; refusing to quote`,
    );
    this.name = 'PegDriftError';
    this.observedPrice = observedPrice;
    this.maxDrift = maxDrift;
  }
}

/**
 * QuoteService wraps a PriceSource and generates PriceQuote objects.
 * It caches the last fetched price per asset for the TTL window to avoid
 * hammering the price API on every checkout page load.
 */
export class QuoteService {
  private readonly source: PriceSource;
  private readonly ttlMs: number;
  private readonly usdcMode: 'pegged' | 'market';
  private readonly usdcMaxPegDrift: number;
  private readonly priceCache = new Map<string, { price: number; fetchedAt: number }>();

  constructor(source: PriceSource, opts: QuoteServiceOptions = {}) {
    this.source = source;
    this.ttlMs = opts.quoteTtlMs ?? DEFAULT_QUOTE_TTL_MS;
    this.usdcMode = opts.usdcMode ?? 'pegged';
    this.usdcMaxPegDrift = opts.usdcMaxPegDrift ?? DEFAULT_USDC_MAX_PEG_DRIFT;
  }

  /**
   * Generate a price quote for the given fiat amount and asset.
   * @param fiatAmount   Amount in USD the merchant wants to receive.
   * @param assetCode    The crypto asset to price.
   *
   * USDC follows QuoteServiceOptions.usdcMode: pegged (default) short-circuits
   * at $1.00 with no source call; market fetches the source's USDC price
   * (TTL-cached like XLM) and throws PegDriftError when it deviates from
   * $1.00 by more than usdcMaxPegDrift, in either direction.
   */
  async quote(fiatAmount: number, assetCode: 'XLM' | 'USDC'): Promise<PriceQuote> {
    if (fiatAmount <= 0) throw new Error('fiatAmount must be positive');

    const pricePerUnit =
      assetCode === 'USDC' && this.usdcMode === 'pegged'
        ? 1.0
        : await this.getCachedPrice(assetCode);

    if (assetCode === 'USDC' && this.usdcMode === 'market') {
      const drift = Math.abs(pricePerUnit - 1.0);
      if (drift > this.usdcMaxPegDrift) {
        throw new PegDriftError(pricePerUnit, this.usdcMaxPegDrift);
      }
    }

    const rawAmount = fiatAmount / pricePerUnit;
    // Stellar amounts have max 7 decimal places
    const cryptoAmount = rawAmount.toFixed(7);

    const now = Date.now();
    const expiresAtMs = now + this.ttlMs;

    return {
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
      fiatAmount,
      fiatCurrency: 'USD',
      assetCode,
      pricePerUnit,
      cryptoAmount,
      source: this.source.name,
    };
  }

  /**
   * Check if a quote is still valid at the given time.
   */
  isValid(quote: PriceQuote, nowMs = Date.now()): boolean {
    return nowMs < quote.expiresAtMs;
  }

  private async getCachedPrice(assetCode: 'XLM' | 'USDC'): Promise<number> {
    const cached = this.priceCache.get(assetCode);
    const now = Date.now();
    if (cached && now - cached.fetchedAt < this.ttlMs) {
      return cached.price;
    }
    const price = await this.source.getUsdPrice(assetCode);
    this.priceCache.set(assetCode, { price, fetchedAt: now });
    return price;
  }
}
