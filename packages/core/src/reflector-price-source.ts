/**
 * reflector-price-source.ts
 *
 * ReflectorPriceSource — an on-chain PriceSource backed by the Reflector oracle
 * network (https://reflector.network), a SEP-40-compatible Soroban price feed.
 *
 * ## What Reflector is
 *
 * Reflector is a decentralised oracle maintained by trusted Stellar ecosystem
 * organisations. Nodes aggregate prices from external sources, sign update
 * transactions with multisig consensus, and write the results to a Soroban
 * contract. Historical prices are immutable once stored.
 *
 * ## Contract interface used
 *
 * ReflectorPulse contracts expose a read-only `lastprice(asset)` method that
 * returns `Option<PriceData>` where `PriceData = { price: i128, timestamp: u64 }`.
 * All prices are denominated in a base asset (USD for most public contracts) and
 * encoded as integers: `usdPrice = price / 10^decimals`.
 *
 * Assets are encoded as the `Asset` enum:
 *   - `Asset::Stellar(Address)` — for Stellar Classic / Soroban token contracts
 *   - `Asset::Other(Symbol)`    — for external tickers such as "XLM", "BTC", etc.
 *
 * The `decimals()` method returns the precision (commonly 14 for USD-quoted feeds).
 *
 * ## Stale-price guard
 *
 * Reflector updates prices every 5 minutes (resolution = 300 s). This class
 * rejects any price whose timestamp is older than MAX_PRICE_AGE_MS (10 minutes
 * by default) to avoid silently using stale data if the oracle has stopped
 * updating.
 *
 * ## No new npm dependencies
 *
 * Uses `rpc.Server` from `@stellar/stellar-sdk` (already a workspace dependency)
 * for read-only simulation. No additional packages are required.
 *
 * ## Known contract addresses
 *
 * ### Mainnet (ReflectorPulse — USD-quoted, free access)
 *   CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN
 *   Source: https://reflector.network docs / README
 *
 * ### Testnet
 *   No stable long-lived testnet deployment is officially maintained.
 *   Use the mainnet contract with testnet RPC only for integration testing
 *   against a local replica, or deploy your own copy from the open-source
 *   reflector-contract repository for unit integration tests.
 *   For CI and unit tests, inject a mock rpc.Server (see test file).
 *
 * ## How to get testnet funds
 *
 * Testnet accounts are funded via Stellar Friendbot:
 *   https://friendbot.stellar.org/?addr=<your-G-address>
 * No funds are required to simulate read-only calls (simulation is free on
 * the read path; this class never submits a transaction).
 *
 * ## Usage
 *
 * ```typescript
 * import { ReflectorPriceSource } from '@stellarflow/core';
 *
 * const source = new ReflectorPriceSource({
 *   rpcUrl: 'https://soroban-testnet.stellar.org',
 *   contractId: 'CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN',
 *   network: 'testnet',
 * });
 *
 * const quoteService = new QuoteService(source);
 * ```
 */

import {
  rpc as SorobanRpc,
  Contract,
  scValToNative,
  Networks,
  BASE_FEE,
  Account,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import type { PriceSource } from './price-quote';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ReflectorPriceSourceOptions {
  /** Soroban RPC endpoint URL. e.g. 'https://soroban-testnet.stellar.org' */
  rpcUrl: string;
  /** Deployed Reflector oracle contract address (C...) */
  contractId: string;
  /** Stellar network. Used to select the correct network passphrase. */
  network: 'testnet' | 'mainnet';
  /**
   * Maximum age of a price record in milliseconds before it is considered stale.
   * Reflector updates every 300 s (5 min); default is 600_000 ms (10 min).
   */
  maxPriceAgeMs?: number;
}

/** Decoded PriceData returned by Reflector's lastprice(). */
interface PriceData {
  price: bigint;
  timestamp: bigint;
}

/**
 * Placeholder account for simulation calls.
 * Sequence 0, never submitted — standard pattern for read-only simulations.
 */
const SIMULATION_ACCOUNT = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

/** Default maximum price age: 10 minutes. Reflector resolution is 5 minutes. */
const DEFAULT_MAX_PRICE_AGE_MS = 600_000;

// ─── ReflectorPriceSource ─────────────────────────────────────────────────────

/**
 * PriceSource implementation backed by a Reflector oracle contract.
 *
 * Uses `rpc.Server.simulateTransaction` for free read-only contract simulation.
 * Never submits a signed transaction; no private key is required.
 *
 * USDC short-circuits at exactly $1.00 (regulated stablecoin; no RPC call).
 * QuoteService owns the depeg guard for every PriceSource, so quotes sourced
 * from Reflector get the same PegDriftError protection as CoinGecko-sourced
 * quotes whenever QuoteServiceOptions.usdcMode is 'market'.
 */
export class ReflectorPriceSource implements PriceSource {
  readonly name = 'Reflector (on-chain oracle)';

  private readonly rpc: SorobanRpc.Server;
  private readonly contractId: string;
  private readonly networkPassphrase: string;
  private readonly maxPriceAgeMs: number;

  constructor(opts: ReflectorPriceSourceOptions) {
    const { rpcUrl, contractId, network, maxPriceAgeMs = DEFAULT_MAX_PRICE_AGE_MS } = opts;

    this.rpc = new SorobanRpc.Server(rpcUrl, {
      allowHttp: rpcUrl.startsWith('http://'),
    });
    this.contractId = contractId;
    this.networkPassphrase =
      network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;
    this.maxPriceAgeMs = maxPriceAgeMs;
  }

  /**
   * Return the current USD price of `assetCode`.
   *
   * - USDC always returns 1.0 (stablecoin short-circuit, no RPC call). Any
   *   market-mode depeg protection lives in QuoteService, which applies it to
   *   every PriceSource implementation identically.
   * - XLM and other assets call `lastprice(Asset::Other(Symbol))` on the
   *   Reflector contract and decode the result.
   *
   * Throws if:
   *   - The oracle returns no price record for the asset.
   *   - The returned price record is older than `maxPriceAgeMs`.
   *   - The simulation fails (network error, contract error, etc.).
   */
  async getUsdPrice(assetCode: 'XLM' | 'USDC'): Promise<number> {
    // USDC is a regulated stablecoin — treat as exactly $1.00.
    // Avoids a contract call and handles the peg case deterministically.
    if (assetCode === 'USDC') return 1.0;

    // Fetch decimals and lastprice in separate simulations.
    // We call decimals() first (or could hardcode 14 for known contracts).
    const decimals = await this._simulateDecimals();
    const priceData = await this._simulateLastPrice(assetCode);

    if (priceData === null) {
      throw new Error(`Reflector oracle returned no price for ${assetCode}`);
    }

    // Stale-price guard: reject prices older than maxPriceAgeMs.
    const priceTimestampMs = Number(priceData.timestamp) * 1000;
    const ageMs = Date.now() - priceTimestampMs;
    if (ageMs > this.maxPriceAgeMs) {
      throw new Error(
        `Reflector price for ${assetCode} is stale: ` +
          `${Math.round(ageMs / 1000)}s old, max allowed ${this.maxPriceAgeMs / 1000}s`,
      );
    }

    // Convert from i128 fixed-point to a JS number.
    // price / 10^decimals — safe for typical oracle precision values.
    const divisor = 10 ** decimals;
    const usdPrice = Number(priceData.price) / divisor;

    if (!isFinite(usdPrice) || usdPrice <= 0) {
      throw new Error(
        `Reflector returned invalid price for ${assetCode}: ${priceData.price} / 10^${decimals}`,
      );
    }

    return usdPrice;
  }

  // ─── Private simulation helpers ──────────────────────────────────────────

  /**
   * Call `decimals()` on the Reflector contract.
   * Returns the number of decimal places used in price encoding (commonly 14).
   */
  private async _simulateDecimals(): Promise<number> {
    const result = await this._simulate('decimals', []);
    const decoded = scValToNative(result);
    if (typeof decoded !== 'number' && typeof decoded !== 'bigint') {
      throw new Error(`Unexpected decimals() result type: ${typeof decoded}`);
    }
    return Number(decoded);
  }

  /**
   * Call `lastprice(asset)` on the Reflector contract.
   * Returns null if the oracle has no record for this asset.
   */
  private async _simulateLastPrice(assetCode: 'XLM' | 'USDC'): Promise<PriceData | null> {
    // Asset::Other(Symbol("XLM")) — encoded as the Soroban enum vec form:
    //   scvVec([scvSymbol("Other"), scvSymbol("XLM")])
    // This is the standard Soroban encoding for a one-field enum variant.
    const assetArg = xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('Other'),
      xdr.ScVal.scvSymbol(assetCode),
    ]);

    const result = await this._simulate('lastprice', [assetArg]);
    const decoded = scValToNative(result);

    // lastprice returns Option<PriceData>: null/None → no price available.
    if (decoded === null || decoded === undefined) {
      return null;
    }

    // PriceData is a struct: { price: i128, timestamp: u64 }.
    // scValToNative decodes it as a plain object { price: bigint, timestamp: bigint }.
    if (
      typeof decoded !== 'object' ||
      !('price' in (decoded as object)) ||
      !('timestamp' in (decoded as object))
    ) {
      throw new Error(
        `Unexpected lastprice() result shape: ${JSON.stringify(decoded)}`,
      );
    }

    const record = decoded as Record<string, unknown>;
    return {
      price: BigInt(record['price'] as string | number | bigint),
      timestamp: BigInt(record['timestamp'] as string | number | bigint),
    };
  }

  /**
   * Run a read-only simulation of a contract method.
   * Returns the raw `xdr.ScVal` from the simulation result.
   * Throws on simulation failure (network error or contract error).
   */
  private async _simulate(
    method: string,
    args: xdr.ScVal[],
  ): Promise<xdr.ScVal> {
    const sourceAccount = new Account(SIMULATION_ACCOUNT, '0');
    const contract = new Contract(this.contractId);

    // Build the read-only simulation transaction (never submitted).
    const tx = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    let simResult: SorobanRpc.Api.SimulateTransactionResponse;
    try {
      simResult = await this.rpc.simulateTransaction(tx);
    } catch (e) {
      throw new Error(
        `Reflector RPC network error calling ${method}: ${String(e)}`,
      );
    }

    if (SorobanRpc.Api.isSimulationError(simResult)) {
      throw new Error(
        `Reflector contract simulation failed for ${method}: ${simResult.error}`,
      );
    }

    if (!SorobanRpc.Api.isSimulationSuccess(simResult)) {
      throw new Error(
        `Reflector contract simulation returned unexpected response for ${method}`,
      );
    }

    const retval = simResult.result?.retval;
    if (!retval) {
      throw new Error(
        `Reflector contract simulation returned no value for ${method}`,
      );
    }

    return retval;
  }
}
