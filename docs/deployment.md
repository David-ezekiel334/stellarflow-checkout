# Deploying StellarFlow Checkout

This page covers two deployment paths for the demo server: a one-click hosted
deployment via the included `render.yaml` manifest, and a manual path for any
server or VPS. Both paths run the same Node.js server produced by
`packages/demo/dist/server.js`.

---

## Hosted deployment (Render)

The repository root contains a `render.yaml` manifest that provisions a Render
web service with a persistent disk. The disk is required: it stores the Horizon
SSE cursor at `/var/data/horizon-cursor.txt` so payments that arrive during a
restart are not missed. Render's free tier does not support persistent disks; use
the **Starter** plan or above.

### Steps

1. **Connect the repository.** In the Render dashboard choose **New → Blueprint**
   and connect your fork of `joshuaodoh122-hub/stellarflow-checkout`.

2. **Set the required environment variables.** The manifest declares two
   variables that you must supply in the Render dashboard (marked `sync: false`
   because they vary per deployment):

   | Variable | Purpose |
   |---|---|
   | `MERCHANT_ADDRESS` | Your Stellar G… public key — funds go here directly. |
   | `ORIGIN_DOMAIN` | The Render service URL (e.g. `stellarflow-demo.onrender.com`). SEP-0007 wallets fetch `https://<ORIGIN_DOMAIN>/.well-known/stellar.toml` to validate the network passphrase before paying; set this to your actual public hostname. Omit to skip the origin-domain parameter in checkout URIs (wallets that require it will reject the payment). |

   The manifest hard-codes `NODE_ENV=production`, `STELLAR_NETWORK=testnet`,
   `PORT=3000`, and `CURSOR_FILE=/var/data/horizon-cursor.txt`. Change them in the
   dashboard if needed.

3. **Production release key.** In `NODE_ENV=production` the escrow release and
   refund endpoints return 503 when `RELEASE_API_KEY` is not set (the server
   logs a warning at startup). If you are using the Soroban escrow flow, set
   `RELEASE_API_KEY` to a strong secret in the Render dashboard. See
   [docs/environment.md](environment.md) for the full variable reference.

4. **Deploy.** Render runs the manifest's `buildCommand` (`npm ci && npm run build`)
   and then `startCommand` (`node packages/demo/dist/server.js`). The health
   check polls `GET /health`.

5. **Verify.** Open your Render URL — the demo storefront loads, and the console
   tab shows the Horizon listener starting with the cursor path
   `/var/data/horizon-cursor.txt`.

### Switching from testnet to mainnet

> ⚠ Mainnet uses real funds. There is no undo.

Change `STELLAR_NETWORK` from `testnet` to `mainnet` in the Render dashboard and
update `MERCHANT_ADDRESS` to a funded mainnet account. The server will print a
mainnet warning at startup. Update your CSP (or the CORS configuration) to allow
`https://horizon.stellar.org`.

---

## Manual deployment

Use this path when deploying to your own server, VPS, or container.

### Prerequisites

- Node.js ≥ 22.12 and npm ≥ 10 (matches `engines` in the workspace manifests).
- A funded Stellar account for `MERCHANT_ADDRESS`.
- A directory with write access for the Horizon cursor file.

### Build

From the repository root:

```bash
npm ci
npm run build
```

The build compiles all TypeScript workspaces to `dist/` in each package.
The demo entry point is `packages/demo/dist/server.js`.

### Configure

Copy the example environment file and fill in your values:

```bash
cp packages/demo/.env.example packages/demo/.env
```

Minimum required variables:

```
MERCHANT_ADDRESS=GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
STELLAR_NETWORK=testnet
```

For production, also set:

```
NODE_ENV=production
RELEASE_API_KEY=<strong secret>
CURSOR_FILE=/var/data/horizon-cursor.txt   # or any persistent path
SESSION_STORE=sqlite
SQLITE_DB_PATH=/var/data/stellarflow-sessions.db
```

See [docs/environment.md](environment.md) for the full variable reference with
defaults and effects.

### Start

```bash
node packages/demo/dist/server.js
```

Or via the package scripts from the repo root:

```bash
cd packages/demo && npm run dev    # ts-node, development only
# or after building:
node ../demo/dist/server.js
```

### Reverse proxy

The demo server binds to `PORT` (default 3000) and does not handle TLS itself.
Put it behind a reverse proxy (nginx, Caddy, etc.) that terminates HTTPS and
forwards to `http://localhost:3000`.

Minimal nginx block:

```nginx
location / {
    proxy_pass http://localhost:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}
```

### Content Security Policy

The demo server emits a `Content-Security-Policy` header on every page response.
The relevant `connect-src` directive includes the Horizon endpoint for the
configured network. If you add a custom proxy or Reflector RPC, add its origin to
the CSP by setting `CORS_ORIGIN` appropriately or modifying `packages/demo/src/app.ts`.

### Persistent cursor and database

The Horizon cursor file and SQLite database (when `SESSION_STORE=sqlite`) must
survive restarts. Point `CURSOR_FILE` and `SQLITE_DB_PATH` at a directory on
persistent storage. Without the cursor, payments that arrive during downtime are
processed as new when the server restarts; sessions created during downtime will
still resolve because Horizon keeps its own history.
