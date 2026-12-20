/**
 * horizon-error.test.ts
 *
 * Tests for mapHorizonSubmitError().
 *
 * Each test uses a fixture built with the real @stellar/stellar-sdk
 * TransactionFailedError constructor to confirm the shape against the actual
 * installed SDK version (acceptance criterion from issue #165).
 *
 * Coverage:
 *   - INSUFFICIENT_BALANCE  — tx_insufficient_balance (tx-level) and op_underfunded (op-level)
 *   - BAD_SEQUENCE          — tx_bad_seq
 *   - NO_TRUSTLINE          — op_no_trust
 *   - TX_EXPIRED            — tx_too_late
 *   - DESTINATION_MISSING   — op_no_destination
 *   - SUBMISSION_FAILED     — any other Horizon result_code
 *   - null for a non-Horizon error (→ caller returns 500)
 */

import { TransactionFailedError } from '@stellar/stellar-sdk';
import { mapHorizonSubmitError } from '../horizon-error';

// ─── Fixture helpers ──────────────────────────────────────────────────────────

/**
 * Build a real TransactionFailedError in the shape Horizon returns.
 *
 * The `operations` key is omitted when Horizon reports a transaction-level
 * failure without evaluating operations; `getResultCodes()` normalises that
 * to []. We mirror both cases.
 */
function makeTransactionFailedError(
  txCode: string,
  opCodes?: string[],
): TransactionFailedError {
  const response = {
    status: 400,
    statusText: 'Transaction Failed',
    data: {
      status: 400,
      title: 'Transaction Failed',
      type: 'https://stellar.org/horizon-errors/transaction_failed',
      details: '',
      instance: '',
      extras: {
        envelope_xdr: 'AAAA',
        result_xdr: 'AAAA',
        result_codes: {
          transaction: txCode,
          ...(opCodes !== undefined ? { operations: opCodes } : {}),
        },
      },
    },
    url: '',
  };
  return new TransactionFailedError('Transaction Failed', response);
}

// ─── INSUFFICIENT_BALANCE — tx_insufficient_balance ──────────────────────────

describe('mapHorizonSubmitError — INSUFFICIENT_BALANCE', () => {
  it('maps tx_insufficient_balance to INSUFFICIENT_BALANCE with status 400', () => {
    const err = makeTransactionFailedError('tx_insufficient_balance', []);
    const result = mapHorizonSubmitError(err);

    expect(result).not.toBeNull();
    expect(result!.status).toBe(400);
    expect(result!.code).toBe('INSUFFICIENT_BALANCE');
    expect(result!.resultCodes).toEqual({ transaction: 'tx_insufficient_balance', operations: [] });
  });

  it('maps op_underfunded (tx_failed + op) to INSUFFICIENT_BALANCE', () => {
    const err = makeTransactionFailedError('tx_failed', ['op_underfunded']);
    const result = mapHorizonSubmitError(err);

    expect(result).not.toBeNull();
    expect(result!.code).toBe('INSUFFICIENT_BALANCE');
    expect(result!.resultCodes!.operations).toContain('op_underfunded');
  });
});

// ─── BAD_SEQUENCE ─────────────────────────────────────────────────────────────

describe('mapHorizonSubmitError — BAD_SEQUENCE', () => {
  it('maps tx_bad_seq (no operations field) to BAD_SEQUENCE', () => {
    // Horizon omits the operations key for transaction-level failures like bad_seq.
    const err = makeTransactionFailedError('tx_bad_seq');
    const result = mapHorizonSubmitError(err);

    expect(result).not.toBeNull();
    expect(result!.status).toBe(400);
    expect(result!.code).toBe('BAD_SEQUENCE');
    expect(result!.resultCodes!.transaction).toBe('tx_bad_seq');
    expect(result!.resultCodes!.operations).toEqual([]);
  });
});

// ─── NO_TRUSTLINE ─────────────────────────────────────────────────────────────

describe('mapHorizonSubmitError — NO_TRUSTLINE', () => {
  it('maps op_no_trust to NO_TRUSTLINE', () => {
    const err = makeTransactionFailedError('tx_failed', ['op_no_trust']);
    const result = mapHorizonSubmitError(err);

    expect(result).not.toBeNull();
    expect(result!.status).toBe(400);
    expect(result!.code).toBe('NO_TRUSTLINE');
    expect(result!.resultCodes!.operations).toContain('op_no_trust');
  });
});

// ─── TX_EXPIRED ───────────────────────────────────────────────────────────────

describe('mapHorizonSubmitError — TX_EXPIRED', () => {
  it('maps tx_too_late to TX_EXPIRED', () => {
    const err = makeTransactionFailedError('tx_too_late');
    const result = mapHorizonSubmitError(err);

    expect(result).not.toBeNull();
    expect(result!.status).toBe(400);
    expect(result!.code).toBe('TX_EXPIRED');
    expect(result!.resultCodes!.transaction).toBe('tx_too_late');
  });
});

// ─── DESTINATION_MISSING ──────────────────────────────────────────────────────

describe('mapHorizonSubmitError — DESTINATION_MISSING', () => {
  it('maps op_no_destination to DESTINATION_MISSING', () => {
    const err = makeTransactionFailedError('tx_failed', ['op_no_destination']);
    const result = mapHorizonSubmitError(err);

    expect(result).not.toBeNull();
    expect(result!.status).toBe(400);
    expect(result!.code).toBe('DESTINATION_MISSING');
    expect(result!.resultCodes!.operations).toContain('op_no_destination');
  });
});

// ─── SUBMISSION_FAILED ────────────────────────────────────────────────────────

describe('mapHorizonSubmitError — SUBMISSION_FAILED', () => {
  it('maps an unrecognised tx result code to SUBMISSION_FAILED', () => {
    const err = makeTransactionFailedError('tx_bad_auth', []);
    const result = mapHorizonSubmitError(err);

    expect(result).not.toBeNull();
    expect(result!.status).toBe(400);
    expect(result!.code).toBe('SUBMISSION_FAILED');
    expect(result!.resultCodes!.transaction).toBe('tx_bad_auth');
  });

  it('maps an unrecognised op result code to SUBMISSION_FAILED', () => {
    const err = makeTransactionFailedError('tx_failed', ['op_bad_auth']);
    const result = mapHorizonSubmitError(err);

    expect(result).not.toBeNull();
    expect(result!.code).toBe('SUBMISSION_FAILED');
  });
});

// ─── Non-Horizon errors → null ────────────────────────────────────────────────

describe('mapHorizonSubmitError — non-Horizon errors', () => {
  it('returns null for a plain Error (→ caller returns 500)', () => {
    expect(mapHorizonSubmitError(new Error('ECONNREFUSED'))).toBeNull();
  });

  it('returns null for a string throw', () => {
    expect(mapHorizonSubmitError('something went wrong')).toBeNull();
  });

  it('returns null for null', () => {
    expect(mapHorizonSubmitError(null)).toBeNull();
  });
});
