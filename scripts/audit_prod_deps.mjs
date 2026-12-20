#!/usr/bin/env node
/**
 * audit_prod_deps.mjs — production-dependency audit gate for CI.
 *
 * Runs `npm audit --omit=dev --audit-level=high --json` and fails the job when
 * any HIGH or CRITICAL advisory affects a production dependency, after
 * applying an explicit, documented allowlist (see ALLOWED_ADVISORY_URLS).
 *
 * Why a wrapper instead of calling `npm audit` directly:
 *   - `npm audit` exits non-zero for any advisory at or above --audit-level,
 *     including advisories that have no fix compatible with dependencies this
 *     repository must pin (see the allowlist rationale below). The wrapper keeps
 *     the HIGH/CRITICAL gate strict while making the unavoidable exceptions
 *     visible in the job log instead of silently lowering the threshold.
 *   - The JSON output is parsed so the gate depends on advisory severity, not
 *     on npm's aggregate exit code.
 *
 * Allowlist policy:
 *   Every entry must carry a reason and an owner note. Removing an entry is a
 *   one-line change; keeping the list short is the point.
 *
 * Usage:
 *   node scripts/audit_prod_deps.mjs
 *
 * Exit codes:
 *   0 — no HIGH/CRITICAL advisory outside the allowlist
 *   1 — at least one gating advisory found (printed with module, title, URL)
 *   2 — npm audit could not be run or its output could not be parsed
 */

import { spawnSync } from 'node:child_process';

/**
 * Advisories that do NOT fail the gate, keyed by their GHSA URL.
 *
 * - GHSA-mrhx-c7xc-m3w5 (zod <4.6.6, HIGH — memory exhaustion while
 *   validating oversized constrained collections): every zod copy in the tree
 *   is a transitive dependency of @creit.tech/stellar-wallets-kit (via
 *   @reown/appkit and @coinbase/cdp-sdk), which pins zod 3.x APIs. Forcing
 *   zod 4.x through an npm override would change runtime behaviour of the
 *   wallet kit inside the shipped widget bundle. The server and demo
 *   packages do not depend on zod at all, so the exposure is the browser
 *   wallet-kit path. Tracking item: bump @creit.tech/stellar-wallets-kit to
 *   a release whose dependency chain carries zod >= 4.6.6, then delete this
 *   entry.
 */
const ALLOWED_ADVISORY_URLS = new Set([
  'https://github.com/advisories/GHSA-mrhx-c7xc-m3w5',
]);

const GATING_SEVERITIES = new Set(['high', 'critical']);

function runAudit() {
  const result = spawnSync(
    'npm',
    ['audit', '--omit=dev', '--audit-level=high', '--json'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  // npm audit exits non-zero when it finds advisories; that is expected and
  // is not itself a gate failure — the parsed JSON below decides.
  if (result.error) {
    console.error(`audit_prod_deps: could not run npm audit: ${result.error.message}`);
    process.exit(2);
  }
  return result.stdout ?? '';
}

function main() {
  const stdout = runAudit();
  let audit;
  try {
    audit = JSON.parse(stdout);
  } catch (err) {
    console.error('audit_prod_deps: npm audit produced no parseable JSON output.');
    console.error(stdout.slice(0, 2000));
    console.error(`parse error: ${err.message}`);
    process.exit(2);
  }

  const vulnerabilities = audit.vulnerabilities ?? {};
  const gating = [];
  const allowlisted = [];

  for (const [moduleName, entry] of Object.entries(vulnerabilities)) {
    // `via` mixes advisory objects with plain module-name strings; the plain
    // strings are inherited findings of dependent packages, not advisories.
    for (const via of entry.via ?? []) {
      if (typeof via !== 'object' || !GATING_SEVERITIES.has(via.severity)) continue;
      const record = {
        module: moduleName,
        severity: via.severity,
        title: via.title,
        url: via.url,
        range: via.range,
        fixAvailable: entry.fixAvailable ?? null,
      };
      if (ALLOWED_ADVISORY_URLS.has(via.url)) {
        allowlisted.push(record);
      } else {
        gating.push(record);
      }
    }
  }

  const totals = audit.metadata?.vulnerabilities ?? null;
  console.log(`audit_prod_deps: audit totals: ${JSON.stringify(totals)}`);

  if (allowlisted.length > 0) {
    console.log('audit_prod_deps: allowlisted HIGH advisories (see script header for rationale):');
    for (const record of allowlisted) {
      console.log(`  - ${record.module} [${record.severity}] ${record.title} (${record.url})`);
    }
  }

  if (gating.length > 0) {
    console.error(`audit_prod_deps: FAIL — ${gating.length} HIGH/CRITICAL advisory/ies outside the allowlist:`);
    for (const record of gating) {
      console.error(
        `  - ${record.module} [${record.severity}] ${record.title} (${record.url}) range=${record.range ?? 'n/a'} fixAvailable=${record.fixAvailable}`,
      );
    }
    console.error('audit_prod_deps: remediate (npm overrides / dependency bumps), then re-run this script.');
    process.exit(1);
  }

  console.log('audit_prod_deps: PASS — no HIGH/CRITICAL production advisories outside the allowlist.');
}

main();
