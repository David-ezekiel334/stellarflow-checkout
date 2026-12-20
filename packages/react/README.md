# @stellarflow/react

React wrapper component for the StellarFlow vanilla checkout widget.

Wraps `@stellarflow/widget` in a `<StellarFlowCheckout>` component that manages the DOM container lifecycle and exposes payment events as typed React props.

## Install

```bash
npm install @stellarflow/react @stellarflow/widget
```

## Usage

```tsx
import { StellarFlowCheckout } from '@stellarflow/react';

function App() {
  return (
    <StellarFlowCheckout
      checkoutUrl="/api/checkout"
      merchantAddress="GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
      amount="29.99"
      currency="USD"
      label="Order #1234"
      onPaid={(detail) => console.log('Payment confirmed', detail)}
      onError={(detail) => console.error('Payment error', detail)}
    />
  );
}
```

See the [main README](../../README.md) for the full prop reference.

## Peer dependencies

- `react >= 18.0.0`
- `react-dom >= 18.0.0`

## License

MIT
