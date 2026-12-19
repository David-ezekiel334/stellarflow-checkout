# Plain-HTML Widget Example

A single-file checkout page that embeds the StellarFlow widget with no build
tooling — just a browser and an HTTP server.

---

## Prerequisites

- A running `@stellarflow/server` instance (see [Quick start](../../../README.md#quick-start-testnet) in the repo root)
- A funded Stellar **testnet** account — get one for free at <https://friendbot.stellar.org>

---

## Serve the page

Any static file server works.  Pick whichever you have available:

```bash
# Option A — Node serve (no install needed)
npx serve docs/examples/plain-html

# Option B — Python (built into macOS and most Linux distros)
python -m http.server 8080 --directory docs/examples/plain-html

# Option C — Node http-server
npx http-server docs/examples/plain-html -p 8080
```

Then open <http://localhost:8080> in your browser.

---

## Point the widget at a local demo server

The `data-api-url` attribute in `index.html` currently points at a placeholder:

```html
data-api-url="https://YOUR-TESTNET-SERVER.example.com"
```

Replace it with your locally running demo server URL — the default is
`http://localhost:3000`:

```html
data-api-url="http://localhost:3000"
```

To start the demo server:

```bash
# From the repo root
cp packages/demo/.env.example packages/demo/.env
# Edit packages/demo/.env — set MERCHANT_ADDRESS to a real testnet G... address
npm run build
cd packages/demo && npm run dev
```

---

## Replace the SRI placeholder

`index.html` loads `stellarflow-widget.js` with a placeholder integrity hash.
To use a real hash:

1. Build the widget:

   ```bash
   npm run build  # from the repo root
   ```

2. Read the hash from the manifest:

   ```bash
   cat packages/widget/dist/stellarflow-widget.manifest.json
   # → { "sri": "sha384-...", "size": ... }
   ```

3. Replace `sha384-PLACEHOLDER` in `index.html` with the `sri` value and copy
   (or symlink) `packages/widget/dist/stellarflow-widget.js` next to `index.html`
   so the script tag resolves.

For self-hosting on a CDN, see [SECURITY.md](../../../SECURITY.md) §
"Subresource Integrity".

---

## Get free testnet funds

<https://friendbot.stellar.org/?addr=YOUR_G_ADDRESS>

Or use the [Stellar Laboratory account creator](https://laboratory.stellar.org/#account-creator).

---

## Payment events

The page listens for three DOM events dispatched by the widget:

| Event | When it fires | Useful fields in `e.detail` |
|-------|--------------|---------------------------|
| `stellarflow:paid` | On-chain payment confirmed | `orderId` |
| `stellarflow:review` | Payment needs manual review | `orderId`, `status` |
| `stellarflow:error` | Network or server error | `message` |

Event details are appended to the on-page list so you can see them without
opening DevTools.
