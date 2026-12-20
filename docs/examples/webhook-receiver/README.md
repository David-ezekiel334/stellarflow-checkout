# Webhook-receiver example

An Express application that receives StellarFlow webhook deliveries, verifies
the HMAC-SHA256 signature using `verifyWebhookSignature` from
`@stellarflow/server`, and deduplicates retried deliveries with the
`X-StellarFlow-Delivery-Id` header.

## Quick start

```bash
# From the repo root
cp docs/examples/webhook-receiver/receiver.ts my-app/src/webhook.ts
```

Set `WEBHOOK_SECRET` in your environment to the same value passed to
`createHttpWebhookHandler` on the StellarFlow server.

## Why `express.raw()`?

The HMAC digest is computed over the **exact bytes** sent over the wire.
Using `express.json()` causes Express to parse and re-serialise the body,
which can change whitespace and produce a different digest.  Always use
`express.raw({ type: 'application/json' })` on the route that handles
StellarFlow deliveries, then call `JSON.parse` yourself after verification.

## Typecheck

```bash
npx tsc -p docs/examples/webhook-receiver/tsconfig.json --noEmit
```
