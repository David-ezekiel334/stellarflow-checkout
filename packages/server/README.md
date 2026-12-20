# @stellarflow/server

Express middleware and session manager for StellarFlow Checkout.

Provides the classic Horizon-based checkout router, the Soroban escrow checkout router, session storage backends (in-memory and SQLite), payment processing, and HTTP webhook delivery.

## Install

```bash
npm install @stellarflow/server @stellarflow/core
```

## Usage

```ts
import express from 'express';
import {
  InMemorySessionStore,
  SessionManager,
  createCheckoutRouter,
} from '@stellarflow/server';
import { QuoteService, CoinGeckoPriceSource } from '@stellarflow/core';

const store = new InMemorySessionStore();
const sessionManager = new SessionManager(store);
const quoteService = new QuoteService(new CoinGeckoPriceSource());

const app = express();
app.use(express.json());
app.use('/api', createCheckoutRouter({
  sessionManager,
  quoteService,
  merchantAddress: 'GMERCHANT...',
  network: 'testnet',
}));
```

See the [main README](../../README.md) for the full endpoint reference, escrow checkout setup, and SQLite configuration.

## License

MIT
