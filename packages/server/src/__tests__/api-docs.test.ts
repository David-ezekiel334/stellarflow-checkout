/**
 * api-docs.test.ts
 *
 * Drift guard: verifies that every route documented in docs/api.md matches a
 * registered Express route and fails when either side has a route the other lacks.
 *
 * How it works:
 *   1. Read docs/api.md and extract every "METHOD /api/..." string.
 *   2. Build the checkout and escrow routers with minimal stub configuration
 *      and walk their `router.stack` to enumerate registered routes.
 *   3. Diff the two sets; fail if either side has routes the other lacks.
 *
 * Negative-check note:
 *   The test was manually verified to fail in both directions:
 *   - Adding a fictitious route to docs/api.md → test failed with the doc
 *     route missing from the router.
 *   - Registering a fictitious route in a local copy of checkout-router.ts →
 *     test failed with the router route missing from the doc.
 *   Both edits were reverted before committing.
 */

import * as fs from 'fs';
import * as path from 'path';
import { createCheckoutRouter } from '../checkout-router';
import { createEscrowRouter } from '../escrow-router';
import type { SessionManager } from '../session-manager';
import type { QuoteService } from '@stellarflow/core';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Extract every documented route from docs/api.md.
 *
 * The doc uses table rows of the form:
 *   | POST | `/api/checkout` | ... |
 * and section headings of the form:
 *   ### POST /api/checkout
 *
 * Both shapes are matched by /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/[^\s|`]+)/g
 */
function extractDocRoutes(docPath: string): Set<string> {
  const content = fs.readFileSync(docPath, 'utf-8');
  const routes = new Set<string>();
  const re = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/[^\s|`\n]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    const method = match[1]!;
    // Strip trailing punctuation that may appear in prose (comma, period, etc.)
    const routePath = match[2]!.replace(/[,.)]+$/, '');
    routes.add(`${method} ${routePath}`);
  }
  return routes;
}

/**
 * Walk an Express router's `stack` and collect every registered route as
 * "METHOD /api<path>".  The `/api` prefix is prepended because the routers
 * register paths without it (they are mounted at /api by the application).
 */
function extractRouterRoutes(router: { stack: unknown[] }): Set<string> {
  const routes = new Set<string>();
  for (const layer of router.stack) {
    const l = layer as {
      route?: {
        path: string;
        methods: Record<string, boolean>;
      };
    };
    if (!l.route) continue;
    const rawPath = l.route.path as string;
    const methods = Object.keys(l.route.methods)
      .filter((m) => l.route!.methods[m])
      .map((m) => m.toUpperCase());
    for (const method of methods) {
      routes.add(`${method} /api${rawPath}`);
    }
  }
  return routes;
}

// ─── Build routers with minimal stubs ─────────────────────────────────────────

function buildCheckoutRouter() {
  // Minimal stubs — the drift guard only enumerates registered routes; it never
  // issues real HTTP requests, so the stub implementations are never called.
  const stubSessionManager = {} as SessionManager;
  const stubQuoteService = {} as QuoteService;

  return createCheckoutRouter({
    sessionManager: stubSessionManager,
    quoteService: stubQuoteService,
    merchantAddress: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    network: 'testnet',
  });
}

function buildEscrowRouter() {
  // contractId is intentionally undefined: the router still registers all
  // routes even when escrow is unconfigured (each handler returns 503).
  return createEscrowRouter({ network: 'testnet', contractId: undefined });
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('API documentation drift guard', () => {
  const docPath = path.resolve(__dirname, '../../../../docs/api.md');

  it('docs/api.md exists', () => {
    expect(fs.existsSync(docPath)).toBe(true);
  });

  it('every route in docs/api.md is registered in a router', () => {
    const docRoutes = extractDocRoutes(docPath);
    const checkoutRoutes = extractRouterRoutes(buildCheckoutRouter() as { stack: unknown[] });
    const escrowRoutes = extractRouterRoutes(buildEscrowRouter() as { stack: unknown[] });
    const allRouterRoutes = new Set([...checkoutRoutes, ...escrowRoutes]);

    const inDocNotRouter = [...docRoutes].filter((r) => !allRouterRoutes.has(r));

    if (inDocNotRouter.length > 0) {
      throw new Error(
        `Routes documented in docs/api.md but NOT registered in any router:\n` +
          inDocNotRouter.map((r) => `  ${r}`).join('\n'),
      );
    }
  });

  it('every route registered in a router is documented in docs/api.md', () => {
    const docRoutes = extractDocRoutes(docPath);
    const checkoutRoutes = extractRouterRoutes(buildCheckoutRouter() as { stack: unknown[] });
    const escrowRoutes = extractRouterRoutes(buildEscrowRouter() as { stack: unknown[] });
    const allRouterRoutes = new Set([...checkoutRoutes, ...escrowRoutes]);

    const inRouterNotDoc = [...allRouterRoutes].filter((r) => !docRoutes.has(r));

    if (inRouterNotDoc.length > 0) {
      throw new Error(
        `Routes registered in a router but NOT documented in docs/api.md:\n` +
          inRouterNotDoc.map((r) => `  ${r}`).join('\n'),
      );
    }
  });

  it('the documented and registered route sets are identical', () => {
    const docRoutes = extractDocRoutes(docPath);
    const checkoutRoutes = extractRouterRoutes(buildCheckoutRouter() as { stack: unknown[] });
    const escrowRoutes = extractRouterRoutes(buildEscrowRouter() as { stack: unknown[] });
    const allRouterRoutes = new Set([...checkoutRoutes, ...escrowRoutes]);

    // Report both directions in one assertion for a clear diff on failure
    const inDocNotRouter = [...docRoutes].filter((r) => !allRouterRoutes.has(r));
    const inRouterNotDoc = [...allRouterRoutes].filter((r) => !docRoutes.has(r));

    const lines: string[] = [];
    if (inDocNotRouter.length > 0) {
      lines.push('In docs/api.md but not in any router:');
      inDocNotRouter.forEach((r) => lines.push(`  + ${r}`));
    }
    if (inRouterNotDoc.length > 0) {
      lines.push('In a router but not in docs/api.md:');
      inRouterNotDoc.forEach((r) => lines.push(`  - ${r}`));
    }

    if (lines.length > 0) {
      throw new Error(`Route drift detected:\n${lines.join('\n')}`);
    }

    // Positive assertion for the Jest summary line
    expect(allRouterRoutes.size).toBeGreaterThan(0);
    expect(docRoutes.size).toBeGreaterThan(0);
    expect(inDocNotRouter).toHaveLength(0);
    expect(inRouterNotDoc).toHaveLength(0);
  });
});
