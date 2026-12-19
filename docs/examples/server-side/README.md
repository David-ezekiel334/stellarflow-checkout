# Server-Side Integration Example

`integration.ts` is a fully compilable TypeScript example that wires together
`@stellarflow/core` and `@stellarflow/server` into a minimal Express checkout
server with SQLite persistence and HTTP webhook delivery.

---

## Prerequisites

- Node.js ≥ 22.12  
- A funded Stellar **testnet** merchant address — get one free at <https://friendbot.stellar.org>  
- The repo installed (`npm install` from the repo root)

---

## Run against the demo server

The easiest way to try the full loop is to run the demo server, which is the
production-quality version of this example:

```bash
# 1. Configure the demo server
cp packages/demo/.env.example packages/demo/.env
# Edit packages/demo/.env — set MERCHANT_ADDRESS to a real testnet G... address

# 2. Build and start
npm run build
cd packages/demo && npm run dev
# → [server] Listening on http://localhost:3000
```

To run `integration.ts` itself (after adding a `.env` with `MERCHANT_ADDRESS`):

```bash
# From the repo root
npx ts-node -p docs/examples/server-side/tsconfig.json \
  docs/examples/server-side/integration.ts
```

---

## Get free testnet funds

<https://friendbot.stellar.org/?addr=YOUR_G_ADDRESS>

Or use the [Stellar Laboratory account creator](https://laboratory.stellar.org/#account-creator).

---

## HMAC webhook verification

`createHttpWebhookHandler` signs every webhook POST with HMAC-SHA256.  Verify
the signature on the receiving end before processing the event:

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto';

function verifyWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string,
  secret: string,
): boolean {
  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

// Express receiver — use express.raw() to keep the body as a Buffer:
app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.headers['x-stellarflow-signature'] as string;
  if (!verifyWebhookSignature(req.body, sig, process.env.WEBHOOK_SECRET!)) {
    res.status(401).send('Invalid signature');
    return;
  }
  const event = JSON.parse(req.body.toString('utf8'));
  // handle event...
  res.sendStatus(200);
});
```

**Key points:**
- Use `express.raw()` (not `express.json()`): the HMAC is computed over the
  exact bytes sent.  Re-serialising a parsed object may change whitespace and
  invalidate the signature.
- Use `timingSafeEqual` for the final comparison to prevent timing-oracle attacks.
- `WEBHOOK_SECRET` must match the secret passed to `createHttpWebhookHandler()`.

See [SECURITY.md](../../../SECURITY.md) § "HTTP webhook signing" for the full
explanation.

---

## Graceful shutdown

The example registers `SIGTERM` and `SIGINT` handlers that:

1. Stop the Horizon SSE stream (`listener.stop()`) — no new events processed.
2. Close the SQLite stores (`sessionStore.close()`, `idempotencyStore.close()`)
   — flushes pending writes and releases the file lock so the next process
   can open the database cleanly.
3. Close the HTTP server and call `process.exit(0)`.

If you switch to in-memory stores (for tests or local dev) you can skip the
`.close()` calls — they have no file descriptor to release.

---

## Typecheck the example

```bash
npx tsc -p docs/examples/server-side/tsconfig.json --noEmit
```

Or, via the root `typecheck` script after the reference is included:

```bash
npm run typecheck
```
