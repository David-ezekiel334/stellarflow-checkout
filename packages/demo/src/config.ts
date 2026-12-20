/**
 * config.ts — environment resolution for the StellarFlow demo server
 *
 * Call `resolveDemoConfig(process.env)` to validate and resolve all
 * environment variables into a typed `DemoConfig` object. Throws `Error`
 * (instead of calling `process.exit`) so that the resolution is fully
 * testable in Jest.
 */

import path from 'path';
import { StrKey } from '@stellar/stellar-sdk';
import type { StellarNetwork } from '@stellarflow/core';

// ─── DemoConfig type ──────────────────────────────────────────────────────────

export interface DemoConfig {
  /** 'testnet' | 'mainnet' */
  network: StellarNetwork;
  /** Validated merchant Stellar address */
  merchantAddress: string;
  /** Optional Soroban escrow contract ID (C...) */
  escrowContractId: string | undefined;
  /** Optional Soroban RPC URL */
  sorobanRpcUrl: string | undefined;
  /** HTTP port for the Express server */
  port: number;
  /** SEP-0007 origin_domain — only emitted when explicitly set */
  originDomain: string | undefined;
  /** Quote TTL in milliseconds */
  quoteTtlMs: number;
  /** USDC quote mode: 'pegged' (default) or 'market' */
  usdcMode: 'pegged' | 'market';
  /** Maximum USDC peg drift in USD before market mode refuses to quote */
  usdcMaxPegDrift: number;
  /** Optional key to protect GET /api/sessions */
  sessionsApiKey: string | undefined;
  /** CORS allowed origin; `false` means same-origin */
  corsOrigin: string | false;
  /** Path to the Horizon cursor file */
  cursorFile: string;
  /** Session store backend: 'memory' | 'sqlite' */
  sessionStore: 'memory' | 'sqlite';
  /**
   * Escrow checkout session store backend: 'memory' | 'sqlite'.
   * SQLite reuses SQLITE_DB_PATH (shared with the classic session and
   * idempotency stores), so escrow sessions survive a server restart.
   */
  escrowSessionStore: 'memory' | 'sqlite';
  /** SQLite database path (used only when a sqlite backend is selected) */
  sqliteDbPath: string;
  /** Price source backend: 'coingecko' | 'reflector' */
  priceSource: 'coingecko' | 'reflector';
  /** Reflector oracle contract ID (required when priceSource='reflector') */
  reflectorContractId: string | undefined;
  /** Reflector Soroban RPC URL */
  reflectorRpcUrl: string | undefined;
  /** Session expiry sweep interval in milliseconds */
  sessionSweepIntervalMs: number;
  /** Optional HTTP webhook delivery URL */
  webhookUrl: string | undefined;
  /** Optional HTTP webhook HMAC secret */
  webhookSecret: string | undefined;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isLocalOriginDomain(domain: string): boolean {
  const host = domain.replace(/^https?:\/\//, '').split(':')[0].toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.startsWith('127.');
}

// ─── resolveDemoConfig ────────────────────────────────────────────────────────

/**
 * Validate and resolve all demo environment variables into a typed config.
 *
 * Throws `Error` on fatal misconfiguration (missing/placeholder
 * MERCHANT_ADDRESS, invalid STELLAR_NETWORK, invalid ESCROW_CONTRACT_ID,
 * missing REFLECTOR_CONTRACT_ID when priceSource=reflector, invalid
 * QUOTE_USDC_MODE, invalid QUOTE_USDC_MAX_PEG_DRIFT).
 *
 * Logs `console.warn` for non-fatal issues (non-HTTPS SOROBAN_RPC_URL when
 * escrow is enabled, localhost ORIGIN_DOMAIN on mainnet).
 */
export function resolveDemoConfig(env: NodeJS.ProcessEnv): DemoConfig {
  // ─── MERCHANT_ADDRESS ───────────────────────────────────────────────────────

  const PLACEHOLDER_PREFIX = 'GXXXXXXXXXXXXXXXXXXXX';
  const merchantAddressRaw = env.MERCHANT_ADDRESS ?? '';
  if (!merchantAddressRaw || merchantAddressRaw.startsWith(PLACEHOLDER_PREFIX)) {
    throw new Error(
      'ERROR: MERCHANT_ADDRESS is not set or is still the placeholder from .env.example.\n' +
      '  Set a real funded Stellar address in packages/demo/.env before starting the server.',
    );
  }
  const merchantAddress = merchantAddressRaw;

  // ─── STELLAR_NETWORK ────────────────────────────────────────────────────────

  const networkRaw = env.STELLAR_NETWORK ?? 'testnet';
  if (networkRaw !== 'testnet' && networkRaw !== 'mainnet') {
    throw new Error('STELLAR_NETWORK must be "testnet" or "mainnet"');
  }
  const network = networkRaw as StellarNetwork;

  if (network === 'mainnet') {
    console.warn('⚠️  MAINNET MODE — real funds will be transferred!');
  }

  // ─── ESCROW_CONTRACT_ID ─────────────────────────────────────────────────────

  const escrowContractId = env.ESCROW_CONTRACT_ID || undefined;
  if (escrowContractId && !StrKey.isValidContract(escrowContractId)) {
    throw new Error(
      'ERROR: ESCROW_CONTRACT_ID is set but is not a valid Stellar contract address (C...).\n' +
      `  Got: "${escrowContractId}"\n` +
      '  Deploy the escrow contract (see contracts/escrow/DEPLOY.md) and set its deployed\n' +
      '  contract ID, or unset ESCROW_CONTRACT_ID to leave the escrow routes disabled (503).',
    );
  }

  // ─── SOROBAN_RPC_URL ────────────────────────────────────────────────────────

  const sorobanRpcUrl = env.SOROBAN_RPC_URL || undefined;
  if (escrowContractId && sorobanRpcUrl) {
    const isLocalRpc =
      sorobanRpcUrl.startsWith('http://localhost') ||
      sorobanRpcUrl.startsWith('http://127.0.0.1');
    if (!sorobanRpcUrl.startsWith('https://') && !isLocalRpc) {
      console.warn(
        '⚠  SOROBAN_RPC_URL is set to a non-HTTPS endpoint while escrow is enabled: ' +
        `"${sorobanRpcUrl}". Signed escrow transactions would be sent over an ` +
        'unencrypted transport. Use an https:// endpoint (http://localhost is allowed for local dev).',
      );
    }
  }

  // ─── PORT ───────────────────────────────────────────────────────────────────

  const port = parseInt(env.PORT ?? '3000', 10);

  // ─── ORIGIN_DOMAIN ──────────────────────────────────────────────────────────

  const originDomain = env.ORIGIN_DOMAIN || undefined;
  if (originDomain && network === 'mainnet' && isLocalOriginDomain(originDomain)) {
    console.warn(
      '⚠️  ORIGIN_DOMAIN is set to a localhost address while STELLAR_NETWORK=mainnet. ' +
      'SEP-0007 wallets validate origin_domain by fetching ' +
      'https://<origin-domain>/.well-known/stellar.toml, which a localhost value can ' +
      'never satisfy. Set ORIGIN_DOMAIN to your public HTTPS host or unset it to omit ' +
      'the parameter entirely.',
    );
  }

  // ─── QUOTE options ──────────────────────────────────────────────────────────

  const quoteTtlMs = parseInt(env.QUOTE_TTL_MS ?? '180000', 10);

  const usdcModeRaw = env.QUOTE_USDC_MODE ?? 'pegged';
  if (usdcModeRaw !== 'pegged' && usdcModeRaw !== 'market') {
    throw new Error('QUOTE_USDC_MODE must be "pegged" or "market"');
  }
  const usdcMode = usdcModeRaw as 'pegged' | 'market';

  const usdcMaxPegDriftRaw = env.QUOTE_USDC_MAX_PEG_DRIFT ?? '0.02';
  const usdcMaxPegDrift = Number(usdcMaxPegDriftRaw);
  if (!Number.isFinite(usdcMaxPegDrift) || usdcMaxPegDrift <= 0) {
    throw new Error(
      'QUOTE_USDC_MAX_PEG_DRIFT must be a positive number (dollars, e.g. 0.02)',
    );
  }

  if (usdcMode === 'market') {
    console.log(
      `[quote] USDC market mode enabled (max peg drift $${usdcMaxPegDrift.toFixed(4)})`,
    );
  }

  // ─── Sessions / CORS ────────────────────────────────────────────────────────

  const sessionsApiKey = env.SESSIONS_API_KEY || undefined;
  const corsOrigin: string | false = (env.CORS_ORIGIN as string | undefined) ?? false;

  // ─── Cursor / session store ─────────────────────────────────────────────────

  const cursorFile =
    env.CURSOR_FILE ??
    path.resolve(__dirname, '../../horizon-cursor.txt');

  const sessionStoreRaw = env.SESSION_STORE ?? 'memory';
  const sessionStore = (
    sessionStoreRaw === 'sqlite' ? 'sqlite' : 'memory'
  ) as 'memory' | 'sqlite';

  // Escrow checkout sessions can persist independently of the classic
  // checkout store: funds sit in the on-chain escrow contract either way, but
  // only a persistent store lets the server keep validating submits and
  // settling those sessions after a restart.
  const escrowSessionStoreRaw = env.ESCROW_SESSION_STORE ?? 'memory';
  const escrowSessionStore = (
    escrowSessionStoreRaw === 'sqlite' ? 'sqlite' : 'memory'
  ) as 'memory' | 'sqlite';

  const sqliteDbPath = env.SQLITE_DB_PATH ?? './stellarflow-sessions.db';

  // ─── Price source ───────────────────────────────────────────────────────────

  const priceSourceRaw = env.PRICE_SOURCE ?? 'coingecko';
  const priceSource = (
    priceSourceRaw === 'reflector' ? 'reflector' : 'coingecko'
  ) as 'coingecko' | 'reflector';

  const reflectorContractId = env.REFLECTOR_CONTRACT_ID || undefined;
  if (priceSource === 'reflector' && !reflectorContractId) {
    throw new Error(
      'ERROR: PRICE_SOURCE=reflector requires REFLECTOR_CONTRACT_ID to be set.\n' +
      '  Set the Reflector oracle contract address in your .env file.',
    );
  }

  const reflectorRpcUrl =
    env.REFLECTOR_RPC_URL ||
    env.SOROBAN_RPC_URL ||
    (network === 'mainnet'
      ? 'https://soroban.stellar.org'
      : 'https://soroban-testnet.stellar.org') ||
    undefined;

  // ─── Sweep / webhooks ───────────────────────────────────────────────────────

  const sessionSweepIntervalMs = parseInt(
    env.SESSION_SWEEP_INTERVAL_MS ?? '60000',
    10,
  );

  const webhookUrl = env.WEBHOOK_URL || undefined;
  const webhookSecret = env.WEBHOOK_SECRET || undefined;

  return {
    network,
    merchantAddress,
    escrowContractId,
    sorobanRpcUrl,
    port,
    originDomain,
    quoteTtlMs,
    usdcMode,
    usdcMaxPegDrift,
    sessionsApiKey,
    corsOrigin,
    cursorFile,
    sessionStore,
    escrowSessionStore,
    sqliteDbPath,
    priceSource,
    reflectorContractId,
    reflectorRpcUrl: reflectorRpcUrl || undefined,
    sessionSweepIntervalMs,
    webhookUrl,
    webhookSecret,
  };
}
