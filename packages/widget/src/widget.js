/**
 * stellarflow-widget.js
 *
 * Vanilla JS embeddable checkout widget — no framework dependency.
 * Supports two payment paths:
 *
 *   PATH A — SEP-0007 deep link / QR code (wallet-agnostic, always available)
 *     • Generates a web+stellar:pay?... URI from the checkout session
 *     • Renders it as a QR code (for mobile wallets) and a clickable deep link
 *     • Works with any SEP-0007-compatible wallet without browser extension
 *
 *   PATH B — In-browser wallet connection via @creit.tech/stellar-wallets-kit
 *     • Customer clicks "Connect Wallet" → kit opens its wallet picker modal
 *     • Kit handles Freighter, Albedo, xBull, Rabet, Lobstr, Hana out of the box
 *     • Widget builds tx server-side (POST /api/checkout/:id/tx), passes XDR to kit
 *     • Kit prompts customer to review and sign in their wallet
 *     • Widget submits signed XDR (POST /api/checkout/:id/submit) to Horizon
 *     • Standard memo-match + dedup confirmation loop via polling
 *
 * Both paths converge on the same server-side confirmation — the Horizon listener
 * matches by MEMO_ID and fires the webhook regardless of which path was used.
 *
 * Usage:
 *   <script src="stellarflow-widget.js"
 *     integrity="sha384-..." crossorigin="anonymous"></script>
 *
 *   <div
 *     data-stellarflow
 *     data-api-url="https://yourstore.com"
 *     data-fiat-amount="9.99"
 *     data-asset="XLM"
 *     data-label="Your Product"
 *   ></div>
 *
 *   <script>StellarFlow.init();</script>
 *
 * Events dispatched (bubble up from the container):
 *   stellarflow:paid     — { detail: { orderId } }
 *   stellarflow:review   — { detail: { orderId, status } }
 *   stellarflow:error    — { detail: { message } }
 *   stellarflow:expired  — { detail: { orderId } }
 */

import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit/sdk';
import { defaultModules } from '@creit.tech/stellar-wallets-kit/modules/utils';
import { KitEventType, SwkAppDarkTheme } from '@creit.tech/stellar-wallets-kit/types';

// ─── Module state ─────────────────────────────────────────────────────────────

let kitInitialized = false;
let connectedAddress = null;
let connectedNetworkPassphrase = null;
let kitUnsubs = [];

// ─── Kit bootstrap ────────────────────────────────────────────────────────────

/**
 * Initialize the kit once — it is a singleton, shared across all widget
 * instances on the page. Must be called in a browser context.
 */
function ensureKitInit(_networkPassphrase) {
  if (kitInitialized) return;
  kitInitialized = true;

  StellarWalletsKit.init({
    theme: SwkAppDarkTheme,
    modules: defaultModules(),
  });

  // Listen for wallet connect/disconnect events globally
  const unsubState = StellarWalletsKit.on(KitEventType.STATE_UPDATED, (event) => {
    connectedAddress = event.payload.address || null;
    connectedNetworkPassphrase = event.payload.networkPassphrase || null;
    // Notify all active widget instances
    document.dispatchEvent(new CustomEvent('stellarflow:kit-state', {
      detail: { address: connectedAddress, networkPassphrase: connectedNetworkPassphrase },
    }));
  });

  const unsubDisconnect = StellarWalletsKit.on(KitEventType.DISCONNECT, () => {
    connectedAddress = null;
    connectedNetworkPassphrase = null;
    document.dispatchEvent(new CustomEvent('stellarflow:kit-state', {
      detail: { address: null, networkPassphrase: null },
    }));
  });

  kitUnsubs.push(unsubState, unsubDisconnect);
}

// ─── Default user-visible strings ────────────────────────────────────────────

/**
 * Default English strings rendered to customers. Pass a subset of these keys
 * in `data-strings` (as a JSON object) to override specific messages.
 * Unknown keys are ignored; invalid JSON falls back to these defaults.
 *
 * Keys are stable identifiers. Do not remove or rename a key without a
 * deprecation path — integrators may reference them by name.
 */
export const WIDGET_STRINGS = {
  triggerLabel: 'Pay with Stellar',
  preparingCheckout: 'Preparing checkout…',
  waitingForPayment: 'Waiting for payment…',
  paymentConfirmed: 'Payment confirmed! Thank you.',
  quoteExpired: 'Quote expired. Please start over for a fresh price.',
  overpaidConfirmed: 'Payment confirmed. Overpayment detected — merchant will reconcile.',
  connectionLost: 'Connection lost — close this window and try again.',
  buildingTransaction: 'Building transaction…',
  checkYourWallet: 'Check your wallet to approve…',
  submittingToNetwork: 'Submitting to Stellar network…',
  submittedWaiting: 'Submitted — waiting for confirmation…',
  paymentIssue: 'Payment issue — merchant has been notified.',
  payWithButton: 'Pay', // used in "Pay {amount} {asset}" button
  payButtonHint: 'Your wallet will ask you to review and approve the transaction.',
  walletIntro: 'Connect your Stellar wallet to pay directly in this page. Supports Freighter, Lobstr, xBull, Albedo, Hana and more.',
  scanQrLabel: 'Scan with any SEP-0007 wallet',
  openInWallet: 'Open in Stellar Wallet App',
  paid: '✅ Paid',
};

// ─── CSS ──────────────────────────────────────────────────────────────────────

const STYLES = `
  .sf-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 12px 24px;
    background: #1a1a2e;
    color: #fff;
    border: none;
    border-radius: 8px;
    font-size: 15px;
    font-weight: 600;
    font-family: system-ui, -apple-system, sans-serif;
    cursor: pointer;
    transition: background 0.2s;
  }
  .sf-btn:hover { background: #16213e; }
  .sf-btn:disabled { opacity: 0.6; cursor: not-allowed; }

  .sf-modal-backdrop {
    position: fixed; inset: 0;
    background: rgba(0,0,0,0.6);
    display: flex; align-items: center; justify-content: center;
    z-index: 9999;
    font-family: system-ui, -apple-system, sans-serif;
  }
  .sf-modal {
    background: #fff;
    border-radius: 16px;
    padding: 32px;
    max-width: 440px;
    width: 90vw;
    box-shadow: 0 20px 60px rgba(0,0,0,0.3);
    position: relative;
    max-height: 90vh;
    overflow-y: auto;
  }
  .sf-modal-close {
    position: absolute; top: 16px; right: 16px;
    background: none; border: none; cursor: pointer;
    font-size: 20px; color: #666;
    width: 32px; height: 32px;
    display: flex; align-items: center; justify-content: center;
    border-radius: 50%;
    transition: background 0.2s;
  }
  .sf-modal-close:hover { background: #f0f0f0; }
  .sf-modal h2 { margin: 0 0 4px; font-size: 18px; color: #1a1a2e; }
  .sf-modal-subtitle { margin: 0 0 20px; font-size: 13px; color: #666; }

  .sf-amount-block {
    background: #f8f9fa;
    border-radius: 10px;
    padding: 16px;
    margin-bottom: 16px;
    text-align: center;
  }
  .sf-amount-crypto { font-size: 28px; font-weight: 700; color: #1a1a2e; }
  .sf-amount-fiat { font-size: 13px; color: #5f6771; margin-top: 2px; }

  .sf-expires { font-size: 12px; color: #f0803c; text-align: center; margin-bottom: 16px; }

  .sf-tabs {
    display: flex;
    border-bottom: 2px solid #e5e7eb;
    margin-bottom: 20px;
    gap: 0;
  }
  .sf-tab {
    flex: 1;
    padding: 10px;
    background: none;
    border: none;
    font-size: 13px;
    font-weight: 600;
    color: #5f6771;
    cursor: pointer;
    border-bottom: 2px solid transparent;
    margin-bottom: -2px;
    transition: color 0.15s, border-color 0.15s;
    font-family: system-ui, -apple-system, sans-serif;
  }
  .sf-tab.active { color: #1a1a2e; border-bottom-color: #1a1a2e; }
  .sf-tab:hover { color: #1a1a2e; }

  .sf-tab-panel { display: none; }
  .sf-tab-panel.active { display: block; }

  .sf-qr-wrap { text-align: center; margin-bottom: 16px; }
  .sf-qr-wrap img {
    width: 180px; height: 180px;
    border: 4px solid #f0f0f0;
    border-radius: 8px;
  }
  .sf-qr-label { font-size: 12px; color: #5f6771; margin-top: 8px; }

  .sf-deeplink {
    display: block;
    text-align: center;
    padding: 12px;
    background: #1a1a2e;
    color: #fff;
    text-decoration: none;
    border-radius: 8px;
    font-size: 14px;
    font-weight: 600;
    margin-bottom: 12px;
    transition: background 0.2s;
  }
  .sf-deeplink:hover { background: #16213e; }

  .sf-wallet-section { margin-bottom: 16px; }
  .sf-wallet-intro { font-size: 13px; color: #555; margin-bottom: 14px; line-height: 1.5; }

  .sf-kit-btn-wrapper {
    margin-bottom: 14px;
  }
  .sf-kit-btn-wrapper stellar-wallets-button {
    display: block;
  }

  .sf-wallet-connected {
    display: flex;
    align-items: center;
    gap: 10px;
    background: #f0fdf4;
    border: 1px solid #bbf7d0;
    border-radius: 8px;
    padding: 10px 14px;
    margin-bottom: 14px;
    font-size: 13px;
  }
  .sf-wallet-addr {
    font-family: monospace;
    font-size: 12px;
    color: #166534;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sf-wallet-dot {
    width: 8px; height: 8px;
    border-radius: 50%;
    background: #22c55e;
    flex-shrink: 0;
  }

  .sf-pay-btn {
    width: 100%;
    padding: 14px;
    background: #1a1a2e;
    color: #fff;
    border: none;
    border-radius: 8px;
    font-size: 15px;
    font-weight: 700;
    cursor: pointer;
    font-family: system-ui, -apple-system, sans-serif;
    transition: background 0.2s;
    margin-bottom: 8px;
  }
  .sf-pay-btn:hover { background: #16213e; }
  .sf-pay-btn:disabled { opacity: 0.6; cursor: not-allowed; }

  .sf-pay-hint { font-size: 12px; color: #5f6771; text-align: center; }

  .sf-status {
    text-align: center;
    font-size: 14px;
    padding: 12px;
    border-radius: 8px;
    margin-top: 12px;
  }
  .sf-status.pending { background: #fff8e1; color: #856404; }
  .sf-status.paid { background: #d1fae5; color: #065f46; font-weight: 700; font-size: 16px; }
  .sf-status.review_required,
  .sf-status.underpayment,
  .sf-status.wrong_asset { background: #fee2e2; color: #991b1b; }
  .sf-status.expired { background: #f3f4f6; color: #6b7280; }
  .sf-status.submitting { background: #eff6ff; color: #1e40af; }

  .sf-error { text-align: center; padding: 20px; color: #991b1b; background: #fee2e2; border-radius: 8px; font-size: 14px; }

  .sf-loader { text-align: center; padding: 40px; color: #5f6771; font-size: 14px; }
  @keyframes sf-spin { to { transform: rotate(360deg); } }
  .sf-spinner {
    display: inline-block;
    width: 16px; height: 16px;
    border: 2px solid #e5e7eb;
    border-top-color: #1a1a2e;
    border-radius: 50%;
    animation: sf-spin 0.8s linear infinite;
    vertical-align: middle;
    margin-right: 6px;
  }

  /* ── Dark theme ─────────────────────────────────────────────────── */
  .sf-theme-dark .sf-modal {
    background: #1e1e2e;
    color: #cdd6f4;
  }
  .sf-theme-dark .sf-modal h2 { color: #cdd6f4; }
  .sf-theme-dark .sf-modal-subtitle { color: #a6adc8; }
  .sf-theme-dark .sf-modal-close { color: #a6adc8; }
  .sf-theme-dark .sf-modal-close:hover { background: #313244; }
  .sf-theme-dark .sf-amount-block { background: #313244; }
  .sf-theme-dark .sf-amount-crypto { color: #cdd6f4; }
  .sf-theme-dark .sf-amount-fiat { color: #a6adc8; }
  .sf-theme-dark .sf-tabs { border-bottom-color: #45475a; }
  .sf-theme-dark .sf-tab { color: #a6adc8; }
  .sf-theme-dark .sf-tab.active { color: #cdd6f4; border-bottom-color: #cdd6f4; }
  .sf-theme-dark .sf-tab:hover { color: #cdd6f4; }
  .sf-theme-dark .sf-status.pending { background: #2d2b1e; color: #f9e2af; }
  .sf-theme-dark .sf-status.paid { background: #1e2b22; color: #a6e3a1; }
  .sf-theme-dark .sf-status.review_required,
  .sf-theme-dark .sf-status.underpayment,
  .sf-theme-dark .sf-status.wrong_asset { background: #2b1e1e; color: #f38ba8; }
  .sf-theme-dark .sf-status.expired { background: #26273a; color: #a6adc8; }
  .sf-theme-dark .sf-status.submitting { background: #1e2535; color: #89b4fa; }
  .sf-theme-dark .sf-error { background: #2b1e1e; color: #f38ba8; }
  .sf-theme-dark .sf-loader { color: #a6adc8; }
  .sf-theme-dark .sf-spinner { border-color: #45475a; border-top-color: #cdd6f4; }
  .sf-theme-dark .sf-qr-wrap img { border-color: #45475a; }
  .sf-theme-dark .sf-qr-label { color: #a6adc8; }
  .sf-theme-dark .sf-pay-hint { color: #a6adc8; }
  .sf-theme-dark .sf-wallet-intro { color: #a6adc8; }
  .sf-theme-dark .sf-wallet-addr { color: #a6e3a1; }
  .sf-theme-dark .sf-wallet-connected { background: #1e2b22; border-color: #40a060; }

  /* ── Reduced motion ─────────────────────────────────────────────── */
  @media (prefers-reduced-motion: reduce) {
    .sf-spinner { animation: none; }
    .sf-btn,
    .sf-pay-btn,
    .sf-modal-close,
    .sf-tab,
    .sf-deeplink { transition: none; }
  }
`;

// ─── Utilities ─────────────────────────────────────────────────────────────────

function injectStyles() {
  if (document.getElementById('sf-styles')) return;
  const style = document.createElement('style');
  style.id = 'sf-styles';
  style.textContent = STYLES;
  document.head.appendChild(style);
}

function formatExpiry(isoString) {
  const secs = Math.floor((new Date(isoString).getTime() - Date.now()) / 1000);
  if (secs <= 0) return 'Quote expired';
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `Quote expires in ${m}:${String(s).padStart(2, '0')}`;
}

function addrShort(addr) {
  if (!addr || addr.length < 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-6)}`;
}

async function apiFetch(url, method, body) {
  const opts = {
    method: method || 'GET',
    headers: { 'Content-Type': 'application/json' },
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  // Error bodies are not guaranteed to be JSON: a proxy can return an HTML
  // 502 page, and 204-style responses can carry an empty body. Parse
  // defensively so callers never surface JSON parser internals.
  let json;
  try {
    json = await res.json();
  } catch {
    const statusText = res.statusText ? ` ${res.statusText}` : '';
    throw new Error(`HTTP ${res.status}${statusText}`);
  }
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

// ─── Widget class ─────────────────────────────────────────────────────────────

class StellarFlowWidget {
  constructor(container, config) {
    this.container = container;
    this.config = config;
    this.modal = null;
    this.pollInterval = null;
    this.expiryInterval = null;
    this.sessionData = null;
    this.networkInfo = null;
    this.activeTab = 'wallet'; // 'wallet' | 'qr'
    this.kitStateListener = null;
    // Guards against concurrent open() calls (e.g. app code iterating over
    // widgets, or a re-enabled button clicked again while the checkout API
    // call is still in flight). Without it, two overlapping calls would append
    // two modals to the DOM.
    this.isOpening = false;
  }

  /**
   * Merge the widget's default strings with any overrides from data-strings.
   * Returns a new object; never mutates WIDGET_STRINGS.
   */
  _resolveStrings() {
    const raw = this.config.stringsRaw;
    if (!raw) return WIDGET_STRINGS;
    let overrides;
    try {
      overrides = JSON.parse(raw);
      if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) {
        throw new TypeError('data-strings must be a JSON object');
      }
    } catch (e) {
      console.error('[StellarFlow] data-strings contains invalid JSON — using defaults.', e);
      return WIDGET_STRINGS;
    }
    // Merge: unknown keys are ignored (only WIDGET_STRINGS keys are used)
    const merged = { ...WIDGET_STRINGS };
    for (const key of Object.keys(WIDGET_STRINGS)) {
      if (key in overrides && typeof overrides[key] === 'string') {
        merged[key] = overrides[key];
      }
    }
    return merged;
  }

  render() {
    const strings = this._resolveStrings();
    const btn = document.createElement('button');
    btn.className = 'sf-btn';
    btn.innerHTML = `${STELLAR_ICON} ${strings.triggerLabel}`;
    btn.addEventListener('click', () => this.open());
    this.container.innerHTML = '';
    this.container.appendChild(btn);
    this.button = btn;
    // Apply theme class to the button's container element
    if (this.config.theme === 'dark') {
      this.container.classList.add('sf-theme-dark');
    }
  }

  async open() {
    // Idempotency guard: a second concurrent call must be a no-op so only one
    // modal/session bootstrap ever runs at a time.
    if (this.isOpening) return;
    this.isOpening = true;

    const strings = this._resolveStrings();
    this.button.disabled = true;
    this.showModal(`<div class="sf-loader"><span class="sf-spinner" aria-hidden="true"></span>${strings.preparingCheckout}</div>`);

    try {
      // Fetch network info and create session in parallel
      const [networkInfo, sessionData] = await Promise.all([
        apiFetch(`${this.config.apiUrl}/api/network`),
        apiFetch(`${this.config.apiUrl}/api/checkout`, 'POST', {
          fiatAmount: parseFloat(this.config.fiatAmount),
          assetCode: this.config.asset || 'XLM',
          label: this.config.label || undefined,
        }),
      ]);

      this.networkInfo = networkInfo;
      this.sessionData = sessionData;

      // Bootstrap kit with the network passphrase from the server
      ensureKitInit(networkInfo.networkPassphrase);

      this.renderPaymentUI();
      this.startPolling();
      this.startExpiryCountdown();
      this.listenToKitState();
    } catch (err) {
      // The modal keeps the human-friendly prefix; the event carries the raw
      // apiFetch error so integrators can branch on the HTTP status text
      // (e.g. /^HTTP 5\d\d/) without parsing prose.
      this.showErrorModal(`Failed to create checkout session: ${err.message}`, err.message);
      this.button.disabled = false;
    } finally {
      // Released on both the success and error paths so a later open() works.
      this.isOpening = false;
    }
  }

  // ─── Kit state listener ──────────────────────────────────────────────────

  listenToKitState() {
    // Update the connected-wallet indicator whenever the kit state changes
    this.kitStateListener = (e) => {
      this.updateWalletIndicator(e.detail.address);
    };
    document.addEventListener('stellarflow:kit-state', this.kitStateListener);
    // Paint the current state immediately
    this.updateWalletIndicator(connectedAddress);
  }

  updateWalletIndicator(address) {
    if (!this.modal) return;
    const indicator = this.modal.querySelector('.sf-wallet-indicator');
    const payBtn = this.modal.querySelector('.sf-pay-btn');
    if (!indicator) return;

    const strings = this._resolveStrings();
    if (address) {
      indicator.innerHTML = `
        <div class="sf-wallet-connected">
          <div class="sf-wallet-dot"></div>
          <span class="sf-wallet-addr">${addrShort(address)}</span>
        </div>
      `;
      if (payBtn) payBtn.disabled = false;
    } else {
      indicator.innerHTML = `<p class="sf-wallet-intro">${strings.walletIntro}</p>`;
      if (payBtn) payBtn.disabled = true;
    }
  }

  // ─── UI ──────────────────────────────────────────────────────────────────

  renderPaymentUI() {
    const { quote, payment, orderId } = this.sessionData;
    const strings = this._resolveStrings();

    const html = `
      <h2>Pay with Stellar</h2>
      <p class="sf-modal-subtitle">${this.sessionData.label || 'Complete your payment'}</p>

      <div class="sf-amount-block">
        <div class="sf-amount-crypto">${quote.cryptoAmount} ${quote.assetCode}</div>
        <div class="sf-amount-fiat">≈ $${quote.fiatAmount.toFixed(2)} USD · 1 ${quote.assetCode} = $${quote.pricePerUnit.toFixed(4)}</div>
      </div>

      <div class="sf-expires" id="sf-expiry-${orderId}">${formatExpiry(quote.expiresAt)}</div>

      <div class="sf-tabs" role="tablist" aria-label="Payment method">
        <button class="sf-tab active" role="tab" id="sf-tab-btn-wallet-${orderId}" data-tab="wallet"
          aria-selected="true" aria-controls="sf-tab-wallet-${orderId}">🔌 Connect Wallet</button>
        <button class="sf-tab" role="tab" id="sf-tab-btn-qr-${orderId}" data-tab="qr" tabindex="-1"
          aria-selected="false" aria-controls="sf-tab-qr-${orderId}">📱 QR / Deep Link</button>
      </div>

      <div class="sf-tab-panel active" role="tabpanel" id="sf-tab-wallet-${orderId}" aria-labelledby="sf-tab-btn-wallet-${orderId}">
        <div class="sf-wallet-section">
          <div class="sf-wallet-indicator">
            <p class="sf-wallet-intro">${strings.walletIntro}</p>
          </div>
          <div class="sf-kit-btn-wrapper" id="sf-kit-btn-${orderId}"></div>
          <button class="sf-pay-btn" id="sf-pay-btn-${orderId}" disabled>
            ${strings.payWithButton} ${quote.cryptoAmount} ${quote.assetCode}
          </button>
          <p class="sf-pay-hint">${strings.payButtonHint}</p>
        </div>
      </div>

      <div class="sf-tab-panel" role="tabpanel" id="sf-tab-qr-${orderId}" aria-labelledby="sf-tab-btn-qr-${orderId}">
        <div class="sf-qr-wrap">
          <img src="${payment.qrDataUrl}" alt="Stellar payment QR code" />
          <div class="sf-qr-label">${strings.scanQrLabel}</div>
        </div>
        <a class="sf-deeplink" href="${payment.sep0007Uri}">${strings.openInWallet}</a>
      </div>

      <div class="sf-status pending" id="sf-status-${orderId}" aria-live="polite" aria-atomic="true">
        <span class="sf-spinner" aria-hidden="true"></span>${strings.waitingForPayment}
      </div>
    `;

    this.modal.querySelector('.sf-modal-content').innerHTML = html;

    // Insert the kit button into the designated slot
    const kitBtnSlot = document.getElementById(`sf-kit-btn-${orderId}`);
    if (kitBtnSlot) {
      StellarWalletsKit.createButton(kitBtnSlot);
    }

    // Wire tab semantics: click selection plus arrow-key navigation inside the
    // tablist (Left/Right move between the two tabs and wrap around). Selection
    // is kept in sync across the active class, aria-selected, and tabindex.
    this.wireTabs(orderId);

    // Wire the Pay button
    const payBtn = document.getElementById(`sf-pay-btn-${orderId}`);
    if (payBtn) {
      payBtn.addEventListener('click', () => this.handleInBrowserPay());
    }

    // Restore current kit state
    this.updateWalletIndicator(connectedAddress);
  }

  // ─── Tab semantics (ARIA tablist/tab/tabpanel) ─────────────────────────────

  /**
   * Wire the modal's two-tab strip as an ARIA tabbed interface:
   *   - role="tablist" on the container, role="tab" on each button,
   *     role="tabpanel" + aria-labelledby on each panel (markup side).
   *   - aria-selected and tabindex track the active tab.
   *   - ArrowLeft/ArrowRight inside the tablist move selection (with wrap).
   * The visual model (active class + hidden panels) is unchanged.
   */
  wireTabs(orderId) {
    const tabs = Array.from(this.modal.querySelectorAll('.sf-tab'));

    const selectTab = (tab) => {
      this.activeTab = tab.dataset.tab;
      tabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
        t.tabIndex = active ? 0 : -1;
      });
      this.modal.querySelectorAll('.sf-tab-panel').forEach((p) => p.classList.remove('active'));
      const panel = this.modal.querySelector(`#sf-tab-${tab.dataset.tab}-${orderId}`);
      if (panel) panel.classList.add('active');
    };

    tabs.forEach((tab) => {
      tab.addEventListener('click', () => selectTab(tab));
    });

    const tablist = this.modal.querySelector('.sf-tabs');
    if (!tablist) return;
    tablist.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const currentIndex = Math.max(0, tabs.findIndex((t) => t.classList.contains('active')));
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const next = tabs[(currentIndex + delta + tabs.length) % tabs.length];
      if (next) {
        selectTab(next);
        next.focus();
      }
    });
  }

  // ─── In-browser payment flow ─────────────────────────────────────────────

  async handleInBrowserPay() {
    if (!connectedAddress) return;

    const { orderId } = this.sessionData;
    const payBtn = document.getElementById(`sf-pay-btn-${orderId}`);
    const statusEl = document.getElementById(`sf-status-${orderId}`);
    const strings = this._resolveStrings();

    if (payBtn) payBtn.disabled = true;

    try {
      // 1. Build the unsigned transaction on the server
      this.setStatus(statusEl, 'submitting', `<span class="sf-spinner" aria-hidden="true"></span>${strings.buildingTransaction}`);

      const { txXdr, networkPassphrase } = await apiFetch(
        `${this.config.apiUrl}/api/checkout/${orderId}/tx`,
        'POST',
        { customerAddress: connectedAddress },
      );

      // 2. Ask the customer to sign via the kit
      this.setStatus(statusEl, 'submitting', `<span class="sf-spinner" aria-hidden="true"></span>${strings.checkYourWallet}`);

      const { signedTxXdr } = await StellarWalletsKit.signTransaction(txXdr, {
        networkPassphrase,
        address: connectedAddress,
      });

      // 3. Submit the signed transaction
      this.setStatus(statusEl, 'submitting', `<span class="sf-spinner" aria-hidden="true"></span>${strings.submittingToNetwork}`);

      await apiFetch(
        `${this.config.apiUrl}/api/checkout/${orderId}/submit`,
        'POST',
        { signedTxXdr },
      );

      // 4. Polling will pick up the confirmation via the Horizon SSE listener
      this.setStatus(statusEl, 'pending', `<span class="sf-spinner" aria-hidden="true"></span>${strings.submittedWaiting}`);

    } catch (err) {
      // User rejected signing — put the button back
      if (
        err.message.toLowerCase().includes('cancel') ||
        err.message.toLowerCase().includes('reject') ||
        err.message.toLowerCase().includes('denied') ||
        err.message.toLowerCase().includes('user')
      ) {
        this.setStatus(statusEl, 'pending', `<span class="sf-spinner"></span>${strings.waitingForPayment}`);
        if (payBtn) payBtn.disabled = false;
      } else {
        this.setStatus(statusEl, 'review_required', `❌ ${err.message}`);
        this.container.dispatchEvent(new CustomEvent('stellarflow:error', {
          bubbles: true,
          detail: { message: err.message },
        }));
      }
    }
  }

  setStatus(el, className, html) {
    if (!el) return;
    el.className = `sf-status ${className}`;
    // Terminal error states are time-sensitive and must be announced immediately.
    // All other transitions (pending, submitting, paid) use polite so they don't
    // interrupt ongoing screen-reader output.
    const assertiveStatuses = ['review_required', 'underpayment', 'wrong_asset', 'expired'];
    el.setAttribute('aria-live', assertiveStatuses.includes(className) ? 'assertive' : 'polite');
    el.innerHTML = html;
  }

  // ─── Polling ──────────────────────────────────────────────────────────────

  startPolling() {
    const { orderId } = this.sessionData;
    const apiUrl = this.config.apiUrl;
    // Budget for transient failures: a single blip (or a handful) must not
    // tear down the modal, but an unreachable API must not leave the customer
    // staring at "Waiting for payment…" forever. Any successful response
    // resets the budget; the fifth consecutive failure is terminal.
    const MAX_CONSECUTIVE_FAILURES = 5;
    let consecutiveFailures = 0;
    this.pollInterval = setInterval(async () => {
      try {
        const data = await apiFetch(`${apiUrl}/api/checkout/${orderId}`);
        consecutiveFailures = 0;
        this.applyStatus(data.status, orderId);
      } catch {
        consecutiveFailures += 1;
        if (consecutiveFailures < MAX_CONSECUTIVE_FAILURES) return;
        this.stopPolling();
        const strings = this._resolveStrings();
        const message = strings.connectionLost;
        const statusEl = document.getElementById(`sf-status-${orderId}`);
        // Reuse the existing review_required styling so the terminal
        // connection state reads like the other attention-requiring states.
        this.setStatus(statusEl, 'review_required', message);
        this.container.dispatchEvent(new CustomEvent('stellarflow:error', {
          bubbles: true, detail: { message },
        }));
      }
    }, 3000);
  }

  applyStatus(status, orderId) {
    const statusEl = document.getElementById(`sf-status-${orderId}`);
    if (!statusEl) return;

    const strings = this._resolveStrings();
    switch (status) {
      case 'paid':
      case 'overpaid':
        // An overpayment is still a confirmed payment: same teardown and
        // success styling, with an extra user-visible reconciliation note.
        this.setStatus(
          statusEl,
          'paid',
          status === 'overpaid'
            ? `✅ ${strings.overpaidConfirmed}`
            : `✅ ${strings.paymentConfirmed}`,
        );
        this.stopPolling();
        this.stopExpiryCountdown();
        if (this.button) { this.button.textContent = strings.paid; this.button.disabled = true; }
        this.container.dispatchEvent(new CustomEvent('stellarflow:paid', {
          bubbles: true, detail: { orderId },
        }));
        if (this.kitStateListener) {
          document.removeEventListener('stellarflow:kit-state', this.kitStateListener);
        }
        setTimeout(() => this.closeModal(), 3000);
        break;

      case 'review_required':
      case 'underpayment':
      case 'wrong_asset':
        this.setStatus(statusEl, 'review_required', `⚠️ ${strings.paymentIssue}`);
        this.stopPolling();
        this.container.dispatchEvent(new CustomEvent('stellarflow:review', {
          bubbles: true, detail: { orderId, status },
        }));
        break;

      case 'expired':
        this.setStatus(statusEl, 'expired', `⏰ ${strings.quoteExpired}`);
        this.stopPolling();
        this.stopExpiryCountdown();
        this.container.dispatchEvent(new CustomEvent('stellarflow:expired', {
          bubbles: true, detail: { orderId },
        }));
        break;

      default:
        // still pending — do nothing, spinner stays
        break;
    }
  }

  startExpiryCountdown() {
    const { orderId, quote } = this.sessionData;
    this.expiryInterval = setInterval(() => {
      const el = document.getElementById(`sf-expiry-${orderId}`);
      if (el) el.textContent = formatExpiry(quote.expiresAt);
    }, 1000);
  }

  stopPolling() {
    if (this.pollInterval) { clearInterval(this.pollInterval); this.pollInterval = null; }
  }

  stopExpiryCountdown() {
    if (this.expiryInterval) { clearInterval(this.expiryInterval); this.expiryInterval = null; }
  }

  // ─── Modal management ─────────────────────────────────────────────────────

  showModal(innerHTML) {
    this.closeModal();
    const backdrop = document.createElement('div');
    backdrop.className = 'sf-modal-backdrop';
    backdrop.innerHTML = `
      <div class="sf-modal" role="dialog" aria-modal="true" aria-label="StellarFlow Checkout">
        <button class="sf-modal-close" aria-label="Close">&times;</button>
        <div class="sf-modal-content">${innerHTML}</div>
      </div>
    `;
    backdrop.querySelector('.sf-modal-close').addEventListener('click', () => {
      this.closeModal();
      if (this.button) this.button.disabled = false;
    });
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        this.closeModal();
        if (this.button) this.button.disabled = false;
      }
    });
    document.body.appendChild(backdrop);
    // Apply dark theme when configured
    if (this.config.theme === 'dark') {
      backdrop.classList.add('sf-theme-dark');
    }
    // Move focus into the dialog so keyboard users start inside it (WCAG 2.1 SC 2.1.2)
    const closeBtn = backdrop.querySelector('.sf-modal-close');
    if (closeBtn) closeBtn.focus();
    // Escape key closes the modal and re-enables the trigger button
    backdrop.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeModal();
        if (this.button) this.button.disabled = false;
      }
    });
    // Focus trap: Tab and Shift+Tab cycle within the modal
    const modal = backdrop.querySelector('.sf-modal');
    if (modal) {
      modal.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        const focusable = Array.from(
          modal.querySelectorAll(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => !el.disabled);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      });
    }
    this.modal = backdrop;
  }

  showErrorModal(message, eventMessage = message) {
    this.showModal(`<div class="sf-error">❌ ${message}</div>`);
    this.container.dispatchEvent(new CustomEvent('stellarflow:error', {
      bubbles: true, detail: { message: eventMessage },
    }));
  }

  closeModal() {
    this.stopPolling();
    this.stopExpiryCountdown();
    if (this.kitStateListener) {
      document.removeEventListener('stellarflow:kit-state', this.kitStateListener);
      this.kitStateListener = null;
    }
    if (this.modal) { this.modal.remove(); this.modal = null; }
  }

  /**
   * Destroy this widget instance.
   *
   * Closes the modal (which also stops polling and the expiry countdown),
   * removes the trigger button's click listener by clearing the container's
   * innerHTML, removes the sf-theme-dark class from the container, and
   * deletes the instance from the registry so the container is considered
   * un-initialised.
   *
   * Safe to call multiple times — subsequent calls are no-ops.
   */
  destroy() {
    this.closeModal();
    // Remove the trigger button (and its click listener) by clearing the
    // container.  This also neutralises any disabled-placeholder markup
    // that may have been rendered by renderDisabledPlaceholder().
    this.container.innerHTML = '';
    this.container.classList.remove('sf-theme-dark');
    this.button = null;
    // Deregister from the module-level registry so this container is treated
    // as never-initialised from now on.
    instanceRegistry.delete(this.container);
  }
}

// ─── Stellar logo icon ────────────────────────────────────────────────────────

// ─── Init-time container validation ──────────────────────────────────────────

/**
 * Assets the widget may request a quote for. Case-sensitive on purpose: the
 * checkout server validates `assetCode` against exactly these two values, so
 * a typo like data-asset="xlm" would otherwise surface only after a customer
 * clicks the button, as a server-side 400 inside the modal.
 */
const SUPPORTED_ASSETS = ['XLM', 'USDC'];

/**
 * Render a disabled placeholder button into a container whose configuration
 * failed init-time validation. The placeholder keeps the widget's layout
 * stable (same .sf-btn styling, including the existing :disabled rules) and
 * explains the offending attribute through `title` so merchants can diagnose
 * a misconfigured embed without opening the modal or the network tab.
 */
function renderDisabledPlaceholder(el, attribute, value) {
  el.innerHTML = '';
  const btn = document.createElement('button');
  btn.className = 'sf-btn';
  btn.disabled = true;
  btn.setAttribute('aria-disabled', 'true');
  btn.title = `StellarFlow checkout unavailable: ${attribute}="${value}" is invalid`;
  btn.textContent = 'Pay with Stellar';
  el.appendChild(btn);
}

/**
 * data-fiat-amount must parse (via Number) to a finite value greater than 0.
 * Missing, empty, zero, non-numeric, and locale-formatted values ("9,99")
 * all fail this check and render the disabled placeholder.
 */
function isValidFiatAmount(raw) {
  const parsed = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(parsed) && parsed > 0;
}

/**
 * data-asset is optional (default XLM) but, when present, must be exactly
 * 'XLM' or 'USDC' — the values the checkout server accepts.
 */
function isValidAsset(raw) {
  return raw === undefined || raw === '' || SUPPORTED_ASSETS.includes(raw);
}

// ─── Stellar logo icon ────────────────────────────────────────────────────────

const STELLAR_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
  <path d="M21.41 8.65l-.021.01L3.64 16.36l-.48-1.04 17.75-8.02c-.67-2.98-3.33-5.19-6.51-5.19-3.67 0-6.65 2.98-6.65 6.65 0 1.38.42 2.66 1.14 3.72L7.44 13.5C6.54 12.14 6 10.51 6 8.76 6 4.22 9.69.53 14.23.53c3.87 0 7.15 2.55 8.26 6.06l.01.03-1.09.03zM2.59 15.35l.02-.01 17.75-8.02.48 1.04L3.09 16.38c.67 2.98 3.33 5.19 6.51 5.19 3.67 0 6.65-2.98 6.65-6.65 0-1.38-.42-2.66-1.14-3.72l1.44-.02c.9 1.37 1.43 3 1.43 4.74 0 4.54-3.69 8.23-8.23 8.23-3.87 0-7.15-2.55-8.26-6.06l-.01-.03 1.09-.71z"/>
</svg>`;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Per-container instance registry. Keyed by the container Element so instances
 * are automatically garbage-collected when the element is removed from the DOM.
 * @type {WeakMap<Element, StellarFlowWidget>}
 */
const instanceRegistry = new WeakMap();

/**
 * Initialize all widgets on the page.
 * @param {string} [selector] CSS selector. Defaults to '[data-stellarflow]'.
 * @returns {StellarFlowWidget[]} The widget instances that were created.
 */
function init(selector) {
  injectStyles();
  const usedSelector = selector || '[data-stellarflow]';
  const containers = document.querySelectorAll(usedSelector);
  const created = [];
  containers.forEach((el, index) => {
    const config = {
      apiUrl: (el.dataset.apiUrl || '').replace(/\/$/, ''),
      fiatAmount: el.dataset.fiatAmount || '0',
      asset: el.dataset.asset || 'XLM',
      label: el.dataset.label || '',
      stringsRaw: el.dataset.strings || null,
      theme: el.dataset.theme === 'dark' ? 'dark' : 'light',
    };
    if (!config.apiUrl) {
      console.error('[StellarFlow] data-api-url is required on', el);
      return;
    }
    // Validate the remaining attributes at init time so a misconfigured embed
    // surfaces immediately, in the merchant's console, instead of as a
    // server-side 400 inside the checkout modal after a customer clicks.
    if (!isValidFiatAmount(el.dataset.fiatAmount)) {
      console.error(
        `[StellarFlow] container ${index} (selector "${usedSelector}"): ` +
        `data-fiat-amount="${el.dataset.fiatAmount ?? ''}" must parse to a finite number greater than 0`
      );
      renderDisabledPlaceholder(el, 'data-fiat-amount', el.dataset.fiatAmount ?? '');
      return;
    }
    if (!isValidAsset(el.dataset.asset)) {
      console.error(
        `[StellarFlow] container ${index} (selector "${usedSelector}"): ` +
        `data-asset="${el.dataset.asset ?? ''}" must be exactly "XLM" or "USDC"`
      );
      renderDisabledPlaceholder(el, 'data-asset', el.dataset.asset ?? '');
      return;
    }
    // Destroy any previous instance on this element so a repeated init() on the
    // same container results in exactly one live button and one live instance.
    if (instanceRegistry.has(el)) {
      instanceRegistry.get(el).destroy();
    }
    const widget = new StellarFlowWidget(el, config);
    instanceRegistry.set(el, widget);
    widget.render();
    created.push(widget);
  });
  return created;
}

/**
 * Destroy the widget instance attached to `selectorOrElement`.
 *
 * - If `selectorOrElement` is a CSS selector, every matching element is destroyed.
 * - If it is an Element, that element's instance is destroyed.
 * - Elements that were never initialised are silently skipped (no-op).
 *
 * @param {string|Element} selectorOrElement
 */
function destroy(selectorOrElement) {
  if (typeof selectorOrElement === 'string') {
    document.querySelectorAll(selectorOrElement).forEach((el) => {
      const instance = instanceRegistry.get(el);
      if (instance) instance.destroy();
    });
  } else if (selectorOrElement instanceof Element) {
    const instance = instanceRegistry.get(selectorOrElement);
    if (instance) instance.destroy();
  }
}

export { init, destroy, StellarFlowWidget };
