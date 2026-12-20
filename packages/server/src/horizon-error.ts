/**
 * horizon-error.ts
 *
 * Maps Horizon transaction-submission errors to stable machine-readable codes
 * so the widget and integrators can distinguish "insufficient balance" from
 * "bad sequence" from "no trustline" without parsing human-readable strings.
 *
 * mapHorizonSubmitError(err) → { status, code, message, resultCodes? }
 *
 * The function reads result_codes via TransactionFailedError.getResultCodes()
 * (the SDK's own accessor), which normalises the operations array to [] when
 * Horizon omits it (transaction-level failures). It falls back gracefully for
 * any error that is not a TransactionFailedError.
 *
 * Code mapping:
 *
 *   Code                   | tx result_codes                          | op result_codes
 *   -----------------------|------------------------------------------|--------------------------
 *   INSUFFICIENT_BALANCE   | tx_insufficient_balance                  | op_underfunded
 *   BAD_SEQUENCE           | tx_bad_seq                               | —
 *   NO_TRUSTLINE           | —                                        | op_no_trust
 *   TX_EXPIRED             | tx_too_late                              | —
 *   DESTINATION_MISSING    | —                                        | op_no_destination
 *   SUBMISSION_FAILED      | anything else                            | anything else
 */

import { TransactionFailedError } from '@stellar/stellar-sdk';

/** Stable machine-readable error codes for Horizon submission failures. */
export type HorizonSubmitErrorCode =
  | 'INSUFFICIENT_BALANCE'
  | 'BAD_SEQUENCE'
  | 'NO_TRUSTLINE'
  | 'TX_EXPIRED'
  | 'DESTINATION_MISSING'
  | 'SUBMISSION_FAILED';

export interface MappedHorizonError {
  /** HTTP status to return to the caller (always 400 for Horizon errors). */
  status: 400;
  /** Stable machine-readable error code. */
  code: HorizonSubmitErrorCode;
  /** Human-readable description suitable for the API error envelope. */
  message: string;
  /** Raw Horizon result_codes for diagnostics, absent for non-Horizon errors. */
  resultCodes?: { transaction: string; operations: string[] };
}

/**
 * Map a Horizon submission error to a stable MappedHorizonError.
 *
 * Returns null for errors that are not Horizon transaction failures (e.g.
 * network errors, unknown errors), so the caller can decide whether to treat
 * them as 500 Internal Server Error.
 */
export function mapHorizonSubmitError(err: unknown): MappedHorizonError | null {
  if (!(err instanceof TransactionFailedError)) {
    return null;
  }

  const { transaction: txCode, operations } = err.getResultCodes();
  const opCodes = operations ?? [];
  const resultCodes = { transaction: txCode, operations: opCodes };

  // ── Transaction-level codes ───────────────────────────────────────────────

  if (txCode === 'tx_insufficient_balance') {
    return {
      status: 400,
      code: 'INSUFFICIENT_BALANCE',
      message: 'Insufficient balance to complete the transaction',
      resultCodes,
    };
  }

  if (txCode === 'tx_bad_seq') {
    return {
      status: 400,
      code: 'BAD_SEQUENCE',
      message: 'Transaction sequence number is incorrect; refresh account and retry',
      resultCodes,
    };
  }

  if (txCode === 'tx_too_late') {
    return {
      status: 400,
      code: 'TX_EXPIRED',
      message: 'Transaction time bounds have passed; quote may have expired',
      resultCodes,
    };
  }

  // ── Operation-level codes (tx_failed wraps per-op results) ────────────────

  if (opCodes.includes('op_underfunded')) {
    return {
      status: 400,
      code: 'INSUFFICIENT_BALANCE',
      message: 'Insufficient balance to complete the payment operation',
      resultCodes,
    };
  }

  if (opCodes.includes('op_no_trust')) {
    return {
      status: 400,
      code: 'NO_TRUSTLINE',
      message: 'The sending account has no trustline for the requested asset',
      resultCodes,
    };
  }

  if (opCodes.includes('op_no_destination')) {
    return {
      status: 400,
      code: 'DESTINATION_MISSING',
      message: 'The destination account does not exist on the network',
      resultCodes,
    };
  }

  // ── Catch-all ─────────────────────────────────────────────────────────────

  return {
    status: 400,
    code: 'SUBMISSION_FAILED',
    message: `Transaction rejected by Horizon: ${txCode}`,
    resultCodes,
  };
}
