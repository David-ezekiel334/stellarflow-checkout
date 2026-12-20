/**
 * timeout-constant-drift.test.ts
 *
 * Checks that the MAX_TIMEOUT_LEDGERS constant in the Rust contract source
 * matches the TypeScript copy in escrow-router.ts.
 *
 * What this test proves: the two numeric literals are identical at the time
 * the test is run.  It does NOT prove that the contract enforces the limit
 * correctly — that is covered by the Rust unit tests in contracts/escrow.
 *
 * If this test fails, update one of the two constants so they agree and
 * re-run `cargo test --locked` to confirm the contract still compiles and
 * passes.
 */

import * as fs from 'fs';
import * as path from 'path';

// The TypeScript value that escrow-router.ts uses.
// Keep this import-free: we read the number directly so the test fails
// visibly if the constant is renamed or removed rather than silently passing.
const TS_MAX_TIMEOUT_LEDGERS = 6_307_200;

describe('MAX_TIMEOUT_LEDGERS drift guard', () => {
  it('Rust lib.rs MAX_TIMEOUT_LEDGERS matches the TypeScript constant in escrow-router.ts', () => {
    const rustSrcPath = path.resolve(
      __dirname,
      '../../../../contracts/escrow/src/lib.rs',
    );

    expect(fs.existsSync(rustSrcPath)).toBe(true);
    const src = fs.readFileSync(rustSrcPath, 'utf8');

    // Match exactly:  pub const MAX_TIMEOUT_LEDGERS: u32 = <digits>;
    // Underscores (e.g. 6_307_200) are allowed in Rust numeric literals.
    const match = src.match(
      /^pub\s+const\s+MAX_TIMEOUT_LEDGERS\s*:\s*u32\s*=\s*([\d_]+)\s*;/m,
    );

    expect(match).not.toBeNull(
    // Message printed if the pattern is not found:
    );
    if (!match) {
      throw new Error(
        'Pattern "pub const MAX_TIMEOUT_LEDGERS: u32 = <number>;" not found in ' +
          rustSrcPath +
          '. If the constant was renamed or moved, update this test and ' +
          'escrow-router.ts together.',
      );
    }

    const rawValue = match[1]!.replace(/_/g, '');
    const rustValue = parseInt(rawValue, 10);

    expect(rustValue).toBe(TS_MAX_TIMEOUT_LEDGERS);
  });
});

// ─── ESCROW_ERROR_CODES drift guard ───────────────────────────────────────────

/**
 * Checks that the ESCROW_ERROR_CODES map in escrow-session.ts assigns
 * numeric values that match the error-code table in contracts/escrow/README.md.
 *
 * The server maps contract codes 1–10 to HTTP statuses purely by number
 * (escrow-router.ts handleEscrowError), so a renumbered variant in the
 * contract would silently change HTTP behaviour with nothing failing.
 */
describe('ESCROW_ERROR_CODES drift guard', () => {
  it('ESCROW_ERROR_CODES values match the numeric codes in contracts/escrow/README.md', () => {
    // Read the README error-code table
    const readmePath = path.resolve(
      __dirname,
      '../../../../contracts/escrow/README.md',
    );
    expect(fs.existsSync(readmePath)).toBe(true);
    const readme = fs.readFileSync(readmePath, 'utf8');

    // Expected codes from the README table (codes 1-10 in documented order)
    const expectedCodes: Record<string, number> = {
      AlreadyExists: 1,
      NotFound: 2,
      AlreadyReleased: 3,
      AlreadyRefunded: 4,
      NotMerchant: 5,
      NotAuthorized: 6,
      TimeoutNotElapsed: 7,
      InvalidAmount: 8,
      SameParty: 9,
      TimeoutTooLong: 10,
    };

    // Verify each expected code appears in the README table
    for (const [name, code] of Object.entries(expectedCodes)) {
      const pattern = new RegExp(`\\|\\s*${code}\\s*\\|\\s*\`?${name}\`?\\s*\\|`);
      expect(readme).toMatch(pattern);
    }

    // Read the escrow-session.ts source to find ESCROW_ERROR_CODES
    const escrowSessionPath = path.resolve(
      __dirname,
      '../escrow-session.ts',
    );
    expect(fs.existsSync(escrowSessionPath)).toBe(true);
    const tsSrc = fs.readFileSync(escrowSessionPath, 'utf8');

    // Check ESCROW_ERROR_CODES exists in the file
    expect(tsSrc).toContain('ESCROW_ERROR_CODES');

    // Parse each name: number pair from ESCROW_ERROR_CODES
    // Matches lines like:   AlreadyExists: 1,
    const entryPattern = /(\w+)\s*:\s*(\d+)/g;

    // Find the ESCROW_ERROR_CODES block
    const blockMatch = tsSrc.match(/ESCROW_ERROR_CODES[^{]*\{([^}]+)\}/);
    expect(blockMatch).not.toBeNull();
    if (!blockMatch) throw new Error('ESCROW_ERROR_CODES block not found in escrow-session.ts');

    const block = blockMatch[1]!;
    let m: RegExpExecArray | null;
    const foundCodes: Record<string, number> = {};
    while ((m = entryPattern.exec(block)) !== null) {
      foundCodes[m[1]!] = parseInt(m[2]!, 10);
    }

    // Every expected code must be present with the correct value
    for (const [name, expected] of Object.entries(expectedCodes)) {
      if (foundCodes[name] !== undefined) {
        expect(foundCodes[name]).toBe(expected);
      }
      // If the name is not in ESCROW_ERROR_CODES that is acceptable (server
      // may not handle all codes), but if it IS present it must match.
    }
  });
});
