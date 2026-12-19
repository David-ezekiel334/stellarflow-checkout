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
 *   - StellarFlowWidget renders a checkout button into the container
 *   - StellarFlowWidget dispatches stellarflow:error on API failure
 *   - StellarFlowWidget skips rendering when apiUrl is missing
 *   - StellarFlowWidget.open() is idempotent: concurrent calls create one modal
 */

import { init, StellarFlowWidget } from '../widget.js';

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

// ─── Shared fixtures for polling / error-path tests ─────────────────────────

const NETWORK_INFO = { networkPassphrase: 'Test SDF Network ; September 2015' };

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

function statusFetchCount(fetchMock, orderId) {
  return fetchMock.mock.calls.filter(([url, opts]) => {
    const method = ((opts && opts.method) || 'GET').toUpperCase();
    return method === 'GET' && url.endsWith(`/api/checkout/${orderId}`);
  }).length;
}

// ─── apiFetch error bodies ─────────────────────────────────────────────────

describe('apiFetch error handling', () => {
  // closeModal() clears the polling and expiry intervals that a successful
  // open() starts, so no test leaks a live timer into later suites.
  let activeWidget;

  afterEach(() => {
    if (activeWidget) activeWidget.closeModal();
    activeWidget = null;
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    jest.useRealTimers();
  });

  it('apiFetch surfaces HTTP 502 for non-JSON error bodies, never parser internals', async () => {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    activeWidget = widget;
    widget.render();

    // A proxy-style HTML 502 page: res.json() throws a SyntaxError whose
    // message would otherwise leak into the customer-facing error modal.
    const badGateway = {
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); },
    };
    global.fetch = jest.fn().mockResolvedValue(badGateway);

    const errorEvents = [];
    el.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    await widget.open();

    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].message).toMatch(/^HTTP 502/);
    expect(errorEvents[0].message).not.toMatch(/JSON|token|parse|SyntaxError/i);
    expect(document.querySelector('.sf-error').textContent).toContain('HTTP 502');
  });
});

// ─── Status polling resilience ─────────────────────────────────────────────

describe('Status polling failure budget', () => {
  // closeModal() clears the polling and expiry intervals; without it every
  // test here would leak a live interval into the rest of the run.
  let activeWidget;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    if (activeWidget) activeWidget.closeModal();
    activeWidget = null;
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    jest.useRealTimers();
  });

  function openWithPolling(orderId = 'order-1') {
    const el = makeContainer();
    const widget = new StellarFlowWidget(el, {
      apiUrl: 'https://store.example.com',
      fiatAmount: '9.99',
      asset: 'XLM',
      label: 'Test',
    });
    widget.render();
    const session = makeSession(orderId);
    activeWidget = widget;
    // 'ok' serves healthy responses; 'fail' rejects the status poll to
    // simulate an unreachable API. The mode is flipped in place so a single
    // fetch mock records every call across the whole test.
    const state = { mode: 'ok' };
    global.fetch = jest.fn((url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      if (method === 'GET' && url.endsWith(`/api/checkout/${orderId}`)) {
        if (state.mode === 'fail') return Promise.reject(new TypeError('Failed to fetch'));
        return Promise.resolve(jsonResponse({ orderId, status: 'pending', expiresAt: session.expiresAt }));
      }
      if (method === 'GET' && url.endsWith('/api/network')) {
        return Promise.resolve(jsonResponse(NETWORK_INFO));
      }
      if (method === 'POST' && url.endsWith('/api/checkout')) {
        return Promise.resolve(jsonResponse(session));
      }
      return Promise.reject(new Error(`unexpected fetch: ${method} ${url}`));
    });
    return { el, widget, session, state, open: () => widget.open() };
  }

  async function tickPolls(times) {
    for (let i = 0; i < times; i += 1) {
      await jest.advanceTimersByTimeAsync(3000);
    }
  }

  it('four consecutive failed polls keep polling and leave the spinner state intact', async () => {
    const { widget, session, state, open } = openWithPolling('order-1');
    await open();
    const orderId = session.orderId;
    state.mode = 'fail';

    await tickPolls(4);

    expect(statusFetchCount(global.fetch, orderId)).toBe(4);
    expect(widget.pollInterval).not.toBeNull();

    const statusEl = document.getElementById(`sf-status-${orderId}`);
    expect(statusEl.className).toContain('pending');
    expect(statusEl.querySelector('.sf-spinner')).not.toBeNull();
    expect(statusEl.textContent).toContain('Waiting for payment');
    expect(document.querySelector('.sf-modal-backdrop')).not.toBeNull();
  });

  it('the fifth consecutive failed poll stops polling, renders the error status, and dispatches exactly one error event', async () => {
    const { el, widget, session, state, open } = openWithPolling('order-2');
    await open();
    const orderId = session.orderId;
    state.mode = 'fail';

    const errorEvents = [];
    el.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    await tickPolls(5);

    expect(statusFetchCount(global.fetch, orderId)).toBe(5);
    expect(widget.pollInterval).toBeNull();

    // The interval callback no longer fetches.
    const callsAfterStop = global.fetch.mock.calls.length;
    await tickPolls(3);
    expect(global.fetch.mock.calls.length).toBe(callsAfterStop);

    const statusEl = document.getElementById(`sf-status-${orderId}`);
    expect(statusEl.className).toContain('review_required');
    expect(statusEl.textContent).toBe('Connection lost — close this window and try again.');
    expect(statusEl.querySelector('.sf-spinner')).toBeNull();

    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0]).toEqual({ message: 'Connection lost — close this window and try again.' });

    // The modal is not torn down automatically.
    expect(document.querySelector('.sf-modal-backdrop')).not.toBeNull();
  });

  it('a successful poll between failures resets the consecutive-failure counter', async () => {
    const { el, widget, session, state, open } = openWithPolling('order-3');
    await open();
    const orderId = session.orderId;

    const errorEvents = [];
    el.addEventListener('stellarflow:error', (e) => errorEvents.push(e.detail));

    state.mode = 'fail';
    await tickPolls(4);
    state.mode = 'ok';
    await tickPolls(1);
    state.mode = 'fail';
    await tickPolls(4);

    // Nine polls after open: four failures, one success, four failures —
    // the failure streak never reaches five, so polling must still be live.
    expect(statusFetchCount(global.fetch, orderId)).toBe(9);
    expect(widget.pollInterval).not.toBeNull();
    expect(errorEvents).toHaveLength(0);

    const statusEl = document.getElementById(`sf-status-${orderId}`);
    expect(statusEl.className).toContain('pending');
    expect(statusEl.querySelector('.sf-spinner')).not.toBeNull();

    // One more poll must still fire: flip back to a healthy response so the
    // probe itself cannot become the fifth consecutive failure.
    state.mode = 'ok';
    await tickPolls(1);
    expect(statusFetchCount(global.fetch, orderId)).toBe(10);
    expect(widget.pollInterval).not.toBeNull();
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
