# @stellarflow/core

Core logic for StellarFlow Checkout: memo matching, idempotency, price quoting, SEP-0007 URI building, and the Horizon payment listener.

## Install

```bash
npm install @stellarflow/core
```

## Overview

This package is the shared foundation for `@stellarflow/server`. It provides:

- **`HorizonPaymentListener`** — SSE-based listener that streams incoming payments to a Stellar address and resumes from a persisted cursor across restarts.
- **`MemoMatcher`** — matches incoming Horizon payment events to open checkout sessions by MEMO_ID.
- **`QuoteService`** — converts a fiat amount to XLM/USDC with a configurable TTL.
- **`buildSep0007Uri`** — constructs SEP-0007 `web+stellar:pay?...` deep-link URIs.
- **`FileCursorStore`** — persists the Horizon paging token to disk for restartable listeners.

## Usage

```ts
import { HorizonPaymentListener, FileCursorStore, QuoteService, CoinGeckoPriceSource } from '@stellarflow/core';

const cursorStore = new FileCursorStore('./horizon-cursor.txt');
const listener = new HorizonPaymentListener('GMERCHANT...', {
  network: 'testnet',
  cursorStore,
});
await listener.start(async (event) => {
  console.log('Payment', event.txHash, event.amount, event.memo);
});
```

See the [main README](../../README.md) for integration examples.

## License

MIT
