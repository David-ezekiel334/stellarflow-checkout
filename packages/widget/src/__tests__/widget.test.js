/**
 * widget.test.js
 *
 * Unit tests for the StellarFlow embeddable widget.
 * Runs in jsdom — no real network calls, no wallet kit.
 *
 * What is tested:
 *   - StellarFlow.init() discovers [data-stellarflow] containers
 *   - StellarFlow.init() ignores containers missing data-api-url
 *   - StellarFlow.init() supports a custom selector
 *   - StellarFlow.init() returns the created widget instances
 *   - StellarFlowWidget renders a checkout button into the container
 *   - StellarFlowWidget dispatches stellarflow:error on API failure
 *   - StellarFlowWidget skips rendering when apiUrl is missing
 *   - StellarFlowWidget.open() is idempotent: concurrent calls create one modal
 *   - handleInBrowserPay() signs and submits via the mocked wallet kit
 *   - StellarFlowWidget.destroy() cleans up modal, intervals, and container
 *   - StellarFlow.destroy() is a no-op for uninitialised elements
 *   - A repeated init() on the same element keeps exactly one live instance
 */

import { init, destroy, StellarFlowWidget, WIDGET_STRINGS } from '../widget.js';
import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit/sdk';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeContainer({ apiUrl = 'https://store.example.com', fiatAmount = '9.99', asset = 'XLM', label = 'Test Order' } = {}) {
  const el = document.createElement('div');
  el.setAttribute('data-stellarflow', '');
  if (apiUrl) el.setAttribute('data-api-url', apiUrl);
  el.setAttribute('data-fiat-amount', fiatAmount);
  el.setAttribute('data-asset', asset);
  el.setAttribute('data-label', label);
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  // Clean up DOM between tests
  document.body.innerHTML = '';
  // Clean up injected style tags
  document.head.innerHTML = '';
});

// ─── init() ──────────────────────────────────────────────────────────────────

describe('StellarFlow.init()', () => {
  it('finds all [data-stellarflow] containers and renders a button in each', () => {
    const c1 = makeContainer();
    const c2 = makeContainer({ label: 'Second Item' });

    init();

    expect(c1.querySelector('button')).not.toBeNull();
    expect(c2.querySelector('button')).not.toBeNull();
  });

  it('does not render into a container missing data-api-url', () => {
    const el = document.createElement('div');
    el.setAttribute('data-stellarflow', '');
    el.setAttribute('data-fiat-amount', '5');
    el.setAttribute('data-asset', 'XLM');
    // no data-api-url
    document.body.appendChild(el);

    init();

    // Should remain empty — no button injected
    expect(el.querySelector('button')).toBeNull();
  });

  it('respects a custom CSS selector', () => {
    const el = document.createElement('div');
    el.setAttribute('data-checkout', '');
    el.setAttribute('data-api-url', 'https://store.example.com');
    el.setAttribute('data-fiat-amount', '5');
    el.setAttribute('data-asset', 'XLM');
    el.setAttribute('data-label', 'Custom');
    document.body.appendChild(el);

    // Default selector should not pick it up
    init('[data-stellarflow]');
    expect(el.querySelector('button')).toBeNull();

    // Custom selector should
    init('[data-checkout]');
    expect(el.querySelector('button')).not.toBeNull();
  });

  it('renders into multiple independent containers without cross-contamination', () => {
    const c1 = makeContainer({ label: 'Item A' });
    const c2 = makeContainer({ label: 'Item B' });

    init();

    // Each container has its own button, not the other's
    const btns1 = c1.querySelectorAll('button');
    const btns2 = c2.querySelectorAll('button');
    expect(btns1.length).toBeGreaterThanOrEqual(1);
    expect(btns2.length).toBeGreaterThanOrEqual(1);
    // Containers don't share DOM
    expect(c1.contains(c2)).toBe(false);
  });

  // ── Init-time validation of data-fiat-amount and data-asset ──────────────

  /**
   * Create a [data-stellarflow] container with explicit attribute presence:
   * any key mapped to `undefined` is left off the element entirely (jsdom
   * would otherwise stringify null into the attribute value).
   */
  function makeRawContainer({ fiatAmount, asset } = {}) {
    const el = document.createElement('div');
    el.setAttribute('data-stellarflow', '');
    el.setAttribute('data-api-url', 'https://store.example.com');
    el.setAttribute('data-label', 'Validated Order');
    if (fiatAmount !== undefined) el.setAttribute('data-fiat-amount', fiatAmount);
    if (asset !== undefined) el.setAttribute('data-asset', asset);
    document.body.appendChild(el);
    return el;
  }

  function silenceConsoleError() {
    return jest.spyOn(console, 'error').mockImplementation(() => {});
  }

  it('invalid data-fiat-amount values render the disabled placeholder, not a checkout button', () => {
    const spy = silenceConsoleError();
    try {
      for (const fiatAmount of ['0', 'abc', '9,99', undefined]) {
        document.body.innerHTML = '';
        const el = makeRawContainer({ fiatAmount });

        init();

        const btn = el.querySelector('button');
        expect(btn).not.toBeNull();
        expect(btn.disabled).toBe(true);
        expect(btn.getAttribute('aria-disabled')).toBe('true');
        expect(btn.title).toContain('data-fiat-amount');
        // The placeholder carries no checkout wiring: clicking it must not
        // bootstrap a session or open the modal.
        btn.click();
        expect(document.querySelector('.sf-modal-backdrop')).toBeNull();
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('data-asset "xlm" and "BTC" render the placeholder; "XLM" and "USDC" render the normal Pay button', () => {
    const spy = silenceConsoleError();
    try {
      for (const asset of ['xlm', 'BTC']) {
        document.body.innerHTML = '';
        const el = makeRawContainer({ fiatAmount: '5', asset });

        init();

        const btn = el.querySelector('button');
        expect(btn.disabled).toBe(true);
        expect(btn.getAttribute('aria-disabled')).toBe('true');
        expect(btn.title).toContain('data-asset');
        expect(btn.title).toContain(asset);
      }

      for (const asset of ['XLM', 'USDC', undefined]) {
        document.body.innerHTML = '';
        const el = makeRawContainer({ fiatAmount: '19.99', asset });

        init();

        const btn = el.querySelector('button');
        expect(btn.disabled).toBe(false);
        expect(btn.getAttribute('aria-disabled')).toBeNull();
        expect(btn.title).toBe('');
        expect(btn.textContent).toMatch(/pay/i);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('logs one console.error naming the offending attribute, its value, and the container index/selector context', () => {
    const spy = silenceConsoleError();
    try {
      const badAmount = makeRawContainer({ fiatAmount: '9,99' });
      const badAsset = makeRawContainer({ fiatAmount: '5', asset: 'BTC' });

      init();

      expect(spy).toHaveBeenCalledTimes(2);
      const messages = spy.mock.calls.map((args) => args.join(' '));
      expect(messages.some((m) =>
        m.includes('data-fiat-amount') && m.includes('9,99') &&
        m.includes('container 0') && m.includes('[data-stellarflow]'))).toBe(true);
      expect(messages.some((m) =>
        m.includes('data-asset') && m.includes('BTC') &&
        m.includes('container 1') && m.includes('[data-stellarflow]'))).toBe(true);

      // Placeholder buttons were still rendered for both containers.
      expect(badAmount.querySelector('button').disabled).toBe(true);
      expect(badAsset.querySelector('button').disabled).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});

// ─── StellarFlowWidget ────────────────────────────────────────────────────────

describe('StellarFlowWidget.render()', () => {
  it('injects a Pay button into the container', () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });

    widget.render();

    const btn = el.querySelector('button');
    expect(btn).not.toBeNull();
    expect(btn.textContent).toMatch(/pay/i);
  });

  it('dispatches stellarflow:error when the checkout API call fails', async () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();

    // Mock fetch to fail
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'Internal server error' }),
    });

    const errorEvents = [];
    el.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    // Trigger the checkout flow by clicking the Pay button
    const btn = el.querySelector('button');
    btn.click();

    // Wait for async fetch handling
    await new Promise((r) => setTimeout(r, 50));

    expect(errorEvents.length).toBeGreaterThanOrEqual(1);
    expect(errorEvents[0]).toHaveProperty('message');
  });

  it('open() is idempotent — concurrent calls do not create duplicate modals', async () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();

    // fetch stays pending until we resolve it — this keeps open() in flight
    // so a second concurrent open() hits the idempotency guard.
    const resolvers = [];
    global.fetch = jest.fn().mockImplementation(
      () => new Promise((resolve) => { resolvers.push(resolve); }),
    );

    const first = widget.open();
    const second = widget.open();

    // While the checkout API call is in flight, the guard must be held…
    expect(widget.isOpening).toBe(true);
    // …and the second call must NOT have appended another modal.
    expect(document.querySelectorAll('.sf-modal-backdrop')).toHaveLength(1);

    // Let the in-flight requests fail so open() runs its error branch.
    const failure = { ok: false, status: 500, json: async () => ({ error: 'Internal server error' }) };
    resolvers.forEach((resolve) => resolve(failure));
    await Promise.allSettled([first, second]);

    // The guard is released in the error branch too (try/finally), so the DOM
    // still holds exactly one (error) modal and a later open() is possible.
    expect(widget.isOpening).toBe(false);
    expect(document.querySelectorAll('.sf-modal-backdrop')).toHaveLength(1);
    expect(widget.button.disabled).toBe(false);
  });

  it('sf-status element has aria-live attribute', () => {
    // Directly verify the setStatus helper sets aria-live correctly.
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });

    // Create a standalone status element that mirrors renderPaymentUI output
    const statusEl = document.createElement('div');
    statusEl.className = 'sf-status pending';
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.setAttribute('aria-atomic', 'true');
    document.body.appendChild(statusEl);

    // Non-error state: aria-live must be "polite"
    widget.setStatus(statusEl, 'pending', 'Waiting for payment…');
    expect(statusEl.getAttribute('aria-live')).toBe('polite');

    widget.setStatus(statusEl, 'submitting', 'Submitting…');
    expect(statusEl.getAttribute('aria-live')).toBe('polite');

    widget.setStatus(statusEl, 'paid', '✅ Payment confirmed!');
    expect(statusEl.getAttribute('aria-live')).toBe('polite');

    // Terminal error states: aria-live must be "assertive"
    widget.setStatus(statusEl, 'review_required', '⚠️ Payment issue');
    expect(statusEl.getAttribute('aria-live')).toBe('assertive');

    widget.setStatus(statusEl, 'underpayment', '⚠️ Underpayment');
    expect(statusEl.getAttribute('aria-live')).toBe('assertive');

    widget.setStatus(statusEl, 'wrong_asset', '⚠️ Wrong asset');
    expect(statusEl.getAttribute('aria-live')).toBe('assertive');

    widget.setStatus(statusEl, 'expired', '⏰ Expired');
    expect(statusEl.getAttribute('aria-live')).toBe('assertive');
  });

});

// ─── Shared fixtures for the in-browser payment flow ────────────────────────

const NETWORK_INFO = { networkPassphrase: 'Test SDF Network ; September 2015' };
const CUSTOMER_ADDRESS = 'GCXODJPP4TM7LDWRFHCZFDXBENESJY6FQ6EHZ2LB2EFFGHXDP3CBJZKN';

function makeSession(orderId = 'order-1') {
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  return {
    orderId,
    status: 'pending',
    label: 'Test Order',
    expiresAt,
    quote: {
      cryptoAmount: '10.0000000',
      assetCode: 'XLM',
      fiatAmount: 9.99,
      pricePerUnit: 0.999,
      expiresAt,
    },
    payment: {
      qrDataUrl: 'data:image/png;base64,AAAA',
      sep0007Uri: 'web+stellar:pay?...',
    },
  };
}

function jsonResponse(body, { ok = true, status = 200, statusText = 'OK' } = {}) {
  return { ok, status, statusText, json: async () => body };
}

// ─── In-browser payment flow (handleInBrowserPay) ────────────────────────────

describe('handleInBrowserPay()', () => {
  // closeModal() clears the polling and expiry intervals that open() starts,
  // so no test leaks a live timer into the rest of the run.
  let activeWidget;

  afterEach(() => {
    if (activeWidget) activeWidget.closeModal();
    activeWidget = null;
    // Restore the kit's default signing behaviour between tests.
    StellarWalletsKit.signTransaction.mockReset();
    StellarWalletsKit.signTransaction.mockResolvedValue({ signedTxXdr: 'MOCK_SIGNED_XDR' });
    // Leave the module-level wallet state disconnected for the next suite.
    const stateCalls = StellarWalletsKit.on.mock.calls.filter(([type]) => type === 'STATE_UPDATED');
    if (stateCalls.length) {
      stateCalls[stateCalls.length - 1][1]({ payload: { address: null, networkPassphrase: null } });
    }
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  /**
   * Boots a widget through a fully successful open(): network info + session
   * creation resolve, the payment UI renders, and the kit is initialized.
   * `overrides` maps "METHOD url" to a response object for specific calls.
   */
  async function openCheckout(orderId, overrides = {}) {
    const apiUrl = 'https://store.example.com';
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl,
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();
    activeWidget = widget;
    const session = makeSession(orderId);

    global.fetch = jest.fn((url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      const key = `${method} ${url}`;
      if (overrides[key]) return Promise.resolve(overrides[key]);
      if (method === 'GET' && url.endsWith('/api/network')) {
        return Promise.resolve(jsonResponse(NETWORK_INFO));
      }
      if (method === 'POST' && url.endsWith('/api/checkout')) {
        return Promise.resolve(jsonResponse(session));
      }
      return Promise.reject(new Error(`unexpected fetch: ${key}`));
    });

    await widget.open();
    return { apiUrl, el, widget, session };
  }

  /** Invokes the kit's registered STATE_UPDATED handler to set the module-level wallet address. */
  function setConnectedWallet(address) {
    const stateCalls = StellarWalletsKit.on.mock.calls.filter(([type]) => type === 'STATE_UPDATED');
    if (!stateCalls.length) throw new Error('kit state handler not registered — open() must succeed first');
    stateCalls[stateCalls.length - 1][1]({
      payload: { address, networkPassphrase: NETWORK_INFO.networkPassphrase },
    });
  }

  function fetchUrls() {
    return global.fetch.mock.calls.map(([url]) => url);
  }

  it('handleInBrowserPay: signs and submits successfully, then sets status to pending', async () => {
    const orderId = 'order-pay-1';
    const txUrl = `https://store.example.com/api/checkout/${orderId}/tx`;
    const submitUrl = `https://store.example.com/api/checkout/${orderId}/submit`;
    const { widget, session } = await openCheckout(orderId, {
      [`POST ${txUrl}`]: jsonResponse({ txXdr: 'TXDR_UNSIGNED', networkPassphrase: NETWORK_INFO.networkPassphrase }),
      [`POST ${submitUrl}`]: jsonResponse({ submitted: true }),
    });
    setConnectedWallet(CUSTOMER_ADDRESS);

    await widget.handleInBrowserPay();

    // Build-tx and submit endpoints were both called with the customer address / signed XDR.
    expect(fetchUrls()).toEqual(expect.arrayContaining([txUrl, submitUrl]));
    const txCall = global.fetch.mock.calls.find(([url]) => url === txUrl);
    expect(txCall[1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(txCall[1].body)).toEqual({ customerAddress: CUSTOMER_ADDRESS });

    // The kit signed the server-built XDR for the connected address.
    expect(StellarWalletsKit.signTransaction).toHaveBeenCalledWith(
      'TXDR_UNSIGNED',
      expect.objectContaining({ address: CUSTOMER_ADDRESS, networkPassphrase: NETWORK_INFO.networkPassphrase }),
    );
    const submitCall = global.fetch.mock.calls.find(([url]) => url === submitUrl);
    expect(JSON.parse(submitCall[1].body)).toEqual({ signedTxXdr: 'MOCK_SIGNED_XDR' });

    const statusEl = document.getElementById(`sf-status-${session.orderId}`);
    expect(statusEl.className).toContain('pending');
    expect(statusEl.textContent).toContain('waiting for confirmation');
  });

  it('handleInBrowserPay: user cancels signing, button is re-enabled', async () => {
    const orderId = 'order-pay-2';
    const txUrl = `https://store.example.com/api/checkout/${orderId}/tx`;
    const submitUrl = `https://store.example.com/api/checkout/${orderId}/submit`;
    const { widget, session } = await openCheckout(orderId, {
      [`POST ${txUrl}`]: jsonResponse({ txXdr: 'TXDR_UNSIGNED', networkPassphrase: NETWORK_INFO.networkPassphrase }),
      [`POST ${submitUrl}`]: jsonResponse({ submitted: true }),
    });
    setConnectedWallet(CUSTOMER_ADDRESS);

    const payBtn = document.getElementById(`sf-pay-btn-${session.orderId}`);
    expect(payBtn.disabled).toBe(false);
    StellarWalletsKit.signTransaction.mockRejectedValueOnce(new Error('User cancelled'));

    await widget.handleInBrowserPay();

    // Cancel path: the submit endpoint is never reached, the button is enabled
    // again, and the status falls back to the pending spinner state.
    expect(fetchUrls()).not.toContain(submitUrl);
    expect(payBtn.disabled).toBe(false);
    const statusEl = document.getElementById(`sf-status-${session.orderId}`);
    expect(statusEl.className).toContain('pending');
    expect(statusEl.textContent).toContain('Waiting for payment');
  });

  it('handleInBrowserPay: submit endpoint returns 400, dispatches stellarflow:error', async () => {
    const orderId = 'order-pay-3';
    const txUrl = `https://store.example.com/api/checkout/${orderId}/tx`;
    const submitUrl = `https://store.example.com/api/checkout/${orderId}/submit`;
    const { el, widget, session } = await openCheckout(orderId, {
      [`POST ${txUrl}`]: jsonResponse({ txXdr: 'TXDR_UNSIGNED', networkPassphrase: NETWORK_INFO.networkPassphrase }),
      [`POST ${submitUrl}`]: { ok: false, status: 400, json: async () => ({ error: 'Invalid signed transaction' }) },
    });
    setConnectedWallet(CUSTOMER_ADDRESS);

    const payBtn = document.getElementById(`sf-pay-btn-${session.orderId}`);
    const errorEvents = [];
    el.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    await widget.handleInBrowserPay();

    expect(fetchUrls()).toContain(submitUrl);
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].message).toBe('Invalid signed transaction');
    const statusEl = document.getElementById(`sf-status-${session.orderId}`);
    expect(statusEl.className).toContain('review_required');
    expect(statusEl.textContent).toContain('Invalid signed transaction');
    // Not a user cancel: the Pay button stays disabled rather than re-enabling.
    expect(payBtn.disabled).toBe(true);
  });

  it('handleInBrowserPay: does nothing when no wallet is connected', async () => {
    const orderId = 'order-pay-4';
    const { widget } = await openCheckout(orderId);
    // No wallet: the module-level connected address stays null.
    setConnectedWallet(null);

    const fetchCallsBefore = global.fetch.mock.calls.length;
    const signCallsBefore = StellarWalletsKit.signTransaction.mock.calls.length;

    await widget.handleInBrowserPay();

    expect(global.fetch.mock.calls.length).toBe(fetchCallsBefore);
    expect(StellarWalletsKit.signTransaction.mock.calls.length).toBe(signCallsBefore);
  });

  it('handleInBrowserPay: build-tx endpoint returns 404, shows error status', async () => {
    const orderId = 'order-pay-5';
    const txUrl = `https://store.example.com/api/checkout/${orderId}/tx`;
    const { el, widget, session } = await openCheckout(orderId, {
      [`POST ${txUrl}`]: { ok: false, status: 404, json: async () => ({ error: 'Checkout session not found' }) },
    });
    setConnectedWallet(CUSTOMER_ADDRESS);

    const errorEvents = [];
    el.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));
    const signCallsBefore = StellarWalletsKit.signTransaction.mock.calls.length;

    await widget.handleInBrowserPay();

    expect(fetchUrls()).toContain(txUrl);
    // The build failed before signing: the kit was never asked to sign.
    expect(StellarWalletsKit.signTransaction.mock.calls.length).toBe(signCallsBefore);
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].message).toBe('Checkout session not found');
    const statusEl = document.getElementById(`sf-status-${session.orderId}`);
    expect(statusEl.className).toContain('review_required');
    expect(statusEl.textContent).toContain('Checkout session not found');
  });
});

// ─── Modal keyboard accessibility ────────────────────────────────────────────

describe('Modal keyboard accessibility', () => {
  it('focus moves to the close button on modal open', () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();
    widget.showModal('<p>Test content</p>');

    const closeBtn = document.querySelector('.sf-modal-close');
    expect(closeBtn).not.toBeNull();
    expect(document.activeElement).toBe(closeBtn);
  });

  it('pressing Escape closes the modal and re-enables the trigger button', () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();
    // Disable the button (as open() does)
    widget.button.disabled = true;
    widget.showModal('<p>Test content</p>');

    expect(document.querySelector('.sf-modal-backdrop')).not.toBeNull();

    // Dispatch Escape on the backdrop
    const backdrop = document.querySelector('.sf-modal-backdrop');
    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    backdrop.dispatchEvent(escEvent);

    // Modal must be gone
    expect(document.querySelector('.sf-modal-backdrop')).toBeNull();
    // Trigger button must be re-enabled
    expect(widget.button.disabled).toBe(false);
  });
});

// ─── apiFetch error-body resilience ─────────────────────────────────────────

describe('apiFetch error handling (rendered through open())', () => {
  let activeWidget;

  afterEach(() => {
    if (activeWidget) activeWidget.closeModal();
    activeWidget = null;
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  it('apiFetch surfaces HTTP 502 for non-JSON error bodies, never parser internals', async () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();
    activeWidget = widget;

    // A proxy 502 page: res.json() itself blows up with a parser error.
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      json: async () => { throw new Error('Unexpected token < in JSON at position 0'); },
    });

    const errorEvents = [];
    el.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    await widget.open();

    expect(errorEvents).toHaveLength(1);
    // The event carries the HTTP status text, not the parser internals.
    expect(errorEvents[0].message).toMatch(/^HTTP 502/);
    expect(errorEvents[0].message).not.toContain('Unexpected token');
    // The modal shows the same human-friendly status text.
    const modal = document.querySelector('.sf-modal');
    expect(modal.textContent).toContain('HTTP 502');
    expect(modal.textContent).not.toContain('Unexpected token');
  });
});

// ─── startPolling failure budget ─────────────────────────────────────────────

describe('startPolling failure budget', () => {
  let activeWidget;

  afterEach(() => {
    if (activeWidget) activeWidget.closeModal();
    activeWidget = null;
    jest.useRealTimers();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  /** Boots a widget through a successful open() so polling is live. */
  async function openPollingCheckout(orderId) {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();
    activeWidget = widget;
    const session = makeSession(orderId);

    global.fetch = jest.fn((url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      if (method === 'GET' && url.endsWith('/api/network')) {
        return Promise.resolve(jsonResponse(NETWORK_INFO));
      }
      if (method === 'POST' && url.endsWith('/api/checkout')) {
        return Promise.resolve(jsonResponse(session));
      }
      return Promise.reject(new Error(`unexpected fetch: ${method} ${url}`));
    });

    await widget.open();
    return { widget, session };
  }

  /** Make every subsequent status poll fail with a network-level error. */
  function failAllStatusPolls() {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  }

  /** Make the next status polls succeed with a pending status payload. */
  function succeedStatusPolls() {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ status: 'pending' }));
  }

  async function flushMicrotasks() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  async function tickPollInterval() {
    jest.advanceTimersByTime(3000);
    await flushMicrotasks();
  }

  it('four consecutive failed polls keep polling and leave the spinner state intact', async () => {
    jest.useFakeTimers();
    const orderId = 'order-poll-1';
    const { widget, session } = await openPollingCheckout(orderId);

    const errorEvents = [];
    widget.container.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    failAllStatusPolls();
    for (let i = 0; i < 4; i++) await tickPollInterval();

    // Budget not exhausted: polling continues and the UI is untouched.
    expect(widget.pollInterval).not.toBeNull();
    expect(errorEvents).toHaveLength(0);
    const statusEl = document.getElementById(`sf-status-${session.orderId}`);
    expect(statusEl.className).toContain('pending');
    expect(statusEl.textContent).toContain('Waiting for payment');
  });

  it('the fifth consecutive failed poll stops polling, renders the error status, and dispatches exactly one error event', async () => {
    jest.useFakeTimers();
    const orderId = 'order-poll-2';
    const { widget, session } = await openPollingCheckout(orderId);

    const errorEvents = [];
    widget.container.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    failAllStatusPolls();
    for (let i = 0; i < 5; i++) await tickPollInterval();

    expect(widget.pollInterval).toBeNull();
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].message).toContain('Connection lost');
    const statusEl = document.getElementById(`sf-status-${session.orderId}`);
    expect(statusEl.className).toContain('review_required');
    expect(statusEl.textContent).toContain('Connection lost');

    // Further ticks dispatch nothing more: polling has been torn down.
    await tickPollInterval();
    await tickPollInterval();
    expect(errorEvents).toHaveLength(1);
  });

  it('a successful poll between failures resets the consecutive-failure counter', async () => {
    jest.useFakeTimers();
    const orderId = 'order-poll-3';
    const { widget, session } = await openPollingCheckout(orderId);

    const errorEvents = [];
    widget.container.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    // Two failures, then a success (budget resets), then four more failures —
    // still below the five-consecutive-failure terminal threshold.
    failAllStatusPolls();
    await tickPollInterval();
    await tickPollInterval();

    succeedStatusPolls();
    await tickPollInterval();

    failAllStatusPolls();
    for (let i = 0; i < 4; i++) await tickPollInterval();

    expect(widget.pollInterval).not.toBeNull();
    expect(errorEvents).toHaveLength(0);
    const statusEl = document.getElementById(`sf-status-${session.orderId}`);
    expect(statusEl.className).toContain('pending');

    // Only a fifth consecutive failure after the reset becomes terminal.
    await tickPollInterval();
    expect(widget.pollInterval).toBeNull();
    expect(errorEvents).toHaveLength(1);
  });
});

// ─── Issue #129: stellarflow:expired event ────────────────────────────────────

describe('stellarflow:expired event (issue #129)', () => {
  let activeWidget;

  afterEach(() => {
    if (activeWidget) activeWidget.closeModal();
    activeWidget = null;
    jest.useRealTimers();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  async function flushMicrotasks() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  it('an expired poll response dispatches exactly one stellarflow:expired event carrying the orderId', async () => {
    jest.useFakeTimers();
    const orderId = 'order-expiry-1';
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();
    activeWidget = widget;
    const session = makeSession(orderId);

    global.fetch = jest.fn((url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      if (method === 'GET' && url.endsWith('/api/network')) {
        return Promise.resolve(jsonResponse(NETWORK_INFO));
      }
      if (method === 'POST' && url.endsWith('/api/checkout')) {
        return Promise.resolve(jsonResponse(session));
      }
      return Promise.reject(new Error(`unexpected fetch: ${method} ${url}`));
    });

    await widget.open();

    const expiredEvents = [];
    el.addEventListener('stellarflow:expired', (e) => expiredEvents.push(e.detail));

    // Switch polling to return expired status
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ status: 'expired' }));

    jest.advanceTimersByTime(3000);
    await flushMicrotasks();

    expect(expiredEvents).toHaveLength(1);
    expect(expiredEvents[0].orderId).toBe(orderId);
  });

  it('polling stops after the expired status is received', async () => {
    jest.useFakeTimers();
    const orderId = 'order-expiry-2';
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();
    activeWidget = widget;
    const session = makeSession(orderId);

    global.fetch = jest.fn((url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      if (method === 'GET' && url.endsWith('/api/network')) {
        return Promise.resolve(jsonResponse(NETWORK_INFO));
      }
      if (method === 'POST' && url.endsWith('/api/checkout')) {
        return Promise.resolve(jsonResponse(session));
      }
      return Promise.reject(new Error(`unexpected fetch: ${method} ${url}`));
    });

    await widget.open();

    const expiredEvents = [];
    el.addEventListener('stellarflow:expired', (e) => expiredEvents.push(e.detail));

    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ status: 'expired' }));

    jest.advanceTimersByTime(3000);
    await flushMicrotasks();

    // Polling should have stopped
    expect(widget.pollInterval).toBeNull();

    // Additional ticks must not fire additional events
    jest.advanceTimersByTime(3000);
    await flushMicrotasks();
    jest.advanceTimersByTime(3000);
    await flushMicrotasks();

    expect(expiredEvents).toHaveLength(1);
  });
});

// ─── Issue #130: data-theme, data-strings, and reduced-motion ─────────────────

describe('data-theme attribute (issue #130)', () => {
  it('data-theme="dark" adds sf-theme-dark class to the container on render', () => {
    const el = document.createElement('div');
    el.setAttribute('data-stellarflow', '');
    el.setAttribute('data-api-url', 'https://store.example.com');
    el.setAttribute('data-fiat-amount', '9.99');
    el.setAttribute('data-asset', 'XLM');
    el.setAttribute('data-label', 'Test');
    el.setAttribute('data-theme', 'dark');
    document.body.appendChild(el);

    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
      theme: 'dark',
    });
    widget.render();

    expect(el.classList.contains('sf-theme-dark')).toBe(true);
  });

  it('without data-theme the container does not receive sf-theme-dark', () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
      theme: 'light',
    });
    widget.render();

    expect(el.classList.contains('sf-theme-dark')).toBe(false);
  });

  it('init() reads data-theme="dark" and passes it to the widget', () => {
    const el = document.createElement('div');
    el.setAttribute('data-stellarflow', '');
    el.setAttribute('data-api-url', 'https://store.example.com');
    el.setAttribute('data-fiat-amount', '9.99');
    el.setAttribute('data-asset', 'XLM');
    el.setAttribute('data-label', 'Test');
    el.setAttribute('data-theme', 'dark');
    document.body.appendChild(el);

    init();

    expect(el.classList.contains('sf-theme-dark')).toBe(true);
  });
});

describe('data-strings attribute (issue #130)', () => {
  it('a valid data-strings JSON object overrides the matching string in the rendered button', () => {
    const el = document.createElement('div');
    el.setAttribute('data-stellarflow', '');
    el.setAttribute('data-api-url', 'https://store.example.com');
    el.setAttribute('data-fiat-amount', '9.99');
    el.setAttribute('data-asset', 'XLM');
    el.setAttribute('data-label', 'Test');
    el.setAttribute('data-strings', JSON.stringify({ triggerLabel: 'Pagar con Stellar' }));
    document.body.appendChild(el);

    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
      stringsRaw: JSON.stringify({ triggerLabel: 'Pagar con Stellar' }),
    });
    widget.render();

    const btn = el.querySelector('button');
    expect(btn.textContent).toContain('Pagar con Stellar');
  });

  it('unknown keys in data-strings are ignored — no error, defaults unchanged', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const el = makeContainer();
      const widget = new StellarFlowWidget(el, {
        apiUrl: 'https://store.example.com',
        fiatAmount: '9.99',
        asset: 'XLM',
        label: 'Test',
        stringsRaw: JSON.stringify({ unknownKey: 'whatever', anotherUnknown: 'value' }),
      });
      widget.render();

      // No console.error for unknown keys
      expect(spy).not.toHaveBeenCalled();
      // Trigger label defaults to the standard value
      const btn = el.querySelector('button');
      expect(btn.textContent).toContain(WIDGET_STRINGS.triggerLabel);
    } finally {
      spy.mockRestore();
    }
  });

  it('invalid JSON in data-strings logs one console.error and falls back to defaults', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const el = makeContainer();
      const widget = new StellarFlowWidget(el, {
        apiUrl: 'https://store.example.com',
        fiatAmount: '9.99',
        asset: 'XLM',
        label: 'Test',
        stringsRaw: 'this is not json {{{',
      });
      widget.render();

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0].join(' ')).toContain('invalid JSON');
      // Trigger label defaults
      const btn = el.querySelector('button');
      expect(btn.textContent).toContain(WIDGET_STRINGS.triggerLabel);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('reduced-motion CSS rule (issue #130)', () => {
  it('the injected <style> element text contains a prefers-reduced-motion block', () => {
    // init() calls injectStyles() which writes the <style> tag
    const el = document.createElement('div');
    el.setAttribute('data-stellarflow', '');
    el.setAttribute('data-api-url', 'https://store.example.com');
    el.setAttribute('data-fiat-amount', '9.99');
    el.setAttribute('data-asset', 'XLM');
    el.setAttribute('data-label', 'Test');
    document.body.appendChild(el);

    init();

    const styleEl = document.head.querySelector('style');
    expect(styleEl).not.toBeNull();
    expect(styleEl.textContent).toContain('prefers-reduced-motion');
    expect(styleEl.textContent).toContain('animation: none');
    expect(styleEl.textContent).toContain('transition: none');
  });
});

// ─── init() returns instances ────────────────────────────────────────────────

describe('StellarFlow.init() — return value', () => {
  it('returns an array of the StellarFlowWidget instances created', () => {
    const c1 = makeContainer();
    const c2 = makeContainer({ label: 'Second' });

    const instances = init();

    expect(Array.isArray(instances)).toBe(true);
    expect(instances).toHaveLength(2);
    instances.forEach((w) => expect(w).toBeInstanceOf(StellarFlowWidget));
  });

  it('returns an empty array when no matching containers exist', () => {
    const instances = init();
    expect(instances).toEqual([]);
  });

  it('does not include instances for containers that failed validation', () => {
    const valid = makeContainer();
    const invalid = document.createElement('div');
    invalid.setAttribute('data-stellarflow', '');
    invalid.setAttribute('data-api-url', 'https://store.example.com');
    invalid.setAttribute('data-fiat-amount', 'not-a-number');
    document.body.appendChild(invalid);

    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const instances = init();
    spy.mockRestore();

    expect(instances).toHaveLength(1);
    expect(instances[0].container).toBe(valid);
  });
});

// ─── StellarFlowWidget.destroy() ─────────────────────────────────────────────

describe('StellarFlowWidget.destroy()', () => {
  it('removes the modal from document.body after destroy', () => {
    jest.useFakeTimers();
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
      stringsRaw: null,
      theme: 'light',
    });
    widget.render();

    // Inject a fake modal directly (bypass the async open flow)
    const backdrop = document.createElement('div');
    backdrop.className = 'sf-modal-backdrop';
    document.body.appendChild(backdrop);
    widget.modal = backdrop;

    widget.destroy();

    expect(document.body.querySelector('.sf-modal-backdrop')).toBeNull();
    jest.useRealTimers();
  });

  it('clears pollInterval and expiryInterval after destroy (fake timers)', () => {
    jest.useFakeTimers();
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
      stringsRaw: null,
      theme: 'light',
    });
    widget.render();

    // Plant fake intervals
    widget.pollInterval = setInterval(() => {}, 3000);
    widget.expiryInterval = setInterval(() => {}, 1000);

    widget.destroy();

    expect(widget.pollInterval).toBeNull();
    expect(widget.expiryInterval).toBeNull();
    jest.useRealTimers();
  });

  it('clears the container innerHTML after destroy', () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
      stringsRaw: null,
      theme: 'light',
    });
    widget.render();

    expect(el.querySelector('button')).not.toBeNull();
    widget.destroy();
    expect(el.innerHTML).toBe('');
  });

  it('removes sf-theme-dark from the container after destroy', () => {
    const el = makeContainer();
    el.classList.add('sf-theme-dark');
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
      stringsRaw: null,
      theme: 'dark',
    });
    widget.render();
    widget.destroy();
    expect(el.classList.contains('sf-theme-dark')).toBe(false);
  });

  it('is safe to call twice (second call is a no-op)', () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
      stringsRaw: null,
      theme: 'light',
    });
    widget.render();
    expect(() => { widget.destroy(); widget.destroy(); }).not.toThrow();
  });
});

// ─── StellarFlow.destroy() — module-level helper ──────────────────────────────

describe('StellarFlow.destroy()', () => {
  it('is a no-op for elements that were never initialised (no throw)', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    expect(() => destroy(el)).not.toThrow();
  });

  it('is a no-op for a selector matching no initialised element', () => {
    expect(() => destroy('#does-not-exist')).not.toThrow();
  });

  it('destroys the widget registered via init()', () => {
    const el = makeContainer();
    const [widget] = init();
    expect(el.querySelector('button')).not.toBeNull();

    destroy(el);

    expect(el.innerHTML).toBe('');
    // After destroy, calling destroy again via the module helper is still safe
    expect(() => destroy(el)).not.toThrow();
  });

  it('destroys by CSS selector', () => {
    const el = makeContainer();
    el.id = 'sf-unique-id';
    init();
    expect(el.querySelector('button')).not.toBeNull();

    destroy('#sf-unique-id');

    expect(el.innerHTML).toBe('');
  });
});

// ─── Repeated init() on same element ─────────────────────────────────────────

describe('repeated init() on the same element', () => {
  it('results in exactly one button after two init() calls', () => {
    const el = makeContainer();
    init();
    init();
    // Only one button should be present in the container
    expect(el.querySelectorAll('button')).toHaveLength(1);
  });

  it('the second init() destroys the first instance', () => {
    const el = makeContainer();
    const [first] = init();
    // Plant a fake interval so we can verify it's cleared
    jest.useFakeTimers();
    first.pollInterval = setInterval(() => {}, 3000);
    const [second] = init();
    expect(second).not.toBe(first);
    // first instance should have been destroyed (pollInterval cleared)
    expect(first.pollInterval).toBeNull();
    jest.useRealTimers();
  });
});
