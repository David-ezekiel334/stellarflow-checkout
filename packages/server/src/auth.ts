/**
 * auth.ts
 *
 * Shared authentication helpers for the StellarFlow server package.
 *
 * Every secret comparison in this package (API keys, per-session tokens) must go
 * through `timingSafeEqualStrings` so that the comparison time does not leak
 * how much of the provided secret matched. Plain `===` on secrets creates a
 * timing oracle; `crypto.timingSafeEqual` on unpadded buffers throws on length
 * mismatch, which reintroduces a length side channel.
 */

import { timingSafeEqual } from 'crypto';

/**
 * Compare two secrets in a timing-safe manner.
 *
 * Length mismatches are rejected before the constant-time comparison, but the
 * reject path still performs a same-length `timingSafeEqual` call so the total
 * work done on the mismatch path is indistinguishable from the match path.
 *
 * Returns true only when `provided` is byte-identical to `expected`.
 */
export function timingSafeEqualStrings(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    // Burn the same comparison cost as the equal-length path.
    timingSafeEqual(expectedBuf, Buffer.alloc(expectedBuf.length));
    return false;
  }

  return timingSafeEqual(expectedBuf, providedBuf);
}
