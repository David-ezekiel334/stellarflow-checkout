# @stellarflow/widget

Vanilla JS embeddable payment widget for StellarFlow Checkout.

Drop a single `<script>` tag into any HTML page to add a Stellar payment button that opens a modal QR-code checkout flow.

## Install

```html
<script
  src="https://unpkg.com/@stellarflow/widget/dist/stellarflow-widget.js"
  crossorigin="anonymous"
></script>
```

Or install from npm and serve from your own CDN:

```bash
npm install @stellarflow/widget
```

## Usage

```html
<div
  id="sf-checkout"
  data-merchant="GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
  data-amount="29.99"
  data-currency="USD"
  data-label="Order #1234"
></div>

<script src="/stellarflow-widget.js"></script>
<script>
  StellarFlow.init('#sf-checkout', { checkoutUrl: '/api/checkout' });

  document.getElementById('sf-checkout').addEventListener('stellarflow:paid', (e) => {
    console.log('Payment confirmed', e.detail);
  });
</script>
```

See the [main README](../../README.md) and [docs/](../../docs/) for the full attribute reference, event list, and theming guide.

## License

MIT
