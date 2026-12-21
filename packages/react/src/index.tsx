/**
 * @stellarflow/react
 *
 * React wrapper for the StellarFlow vanilla checkout widget.
 *
 * Usage:
 *   import { StellarFlowCheckout } from '@stellarflow/react';
 *
 *   <StellarFlowCheckout
 *     apiUrl="https://yourstore.com"
 *     fiatAmount={9.99}
 *     asset="XLM"
 *     label="Digital Download"
 *     onPaid={(detail) => fulfil(detail.orderId)}
 *     onReview={(detail) => flag(detail.orderId)}
 *     onError={(detail) => report(detail.message)}
 *   />
 *
 * The component renders a <div> carrying the equivalent data-* attributes that
 * the vanilla widget reads, then calls StellarFlow.init() scoped to that div on
 * mount. Event listeners are removed and the container is cleaned up on unmount
 * so repeated mount/unmount cycles do not accumulate Pay buttons.
 *
 * Callback freshness: onPaid, onReview, and onError are stored in refs updated
 * on every render. The registered listeners read ref.current, so the latest
 * callback is always invoked without re-registering listeners on every render.
 *
 * react and react-dom are peer dependencies — they are not bundled here.
 */

import React, { useEffect, useId, useRef } from 'react';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PaidDetail {
  orderId: string;
}

export interface ReviewDetail {
  orderId: string;
  status: string;
}

export interface ErrorDetail {
  message: string;
}

export interface StellarFlowCheckoutProps {
  /** Base URL of your StellarFlow server (required). */
  apiUrl: string;
  /** Amount in fiat currency the customer should pay (required). */
  fiatAmount: number;
  /** Stellar asset to request. Defaults to 'XLM'. */
  asset?: 'XLM' | 'USDC';
  /** Human-readable label shown inside the widget (optional). */
  label?: string;
  /** Called when a stellarflow:paid event fires from the widget container. */
  onPaid?: (detail: PaidDetail) => void;
  /** Called when a stellarflow:review event fires from the widget container. */
  onReview?: (detail: ReviewDetail) => void;
  /**
   * Called when a stellarflow:error event fires from the widget container.
   * The widget dispatches this event for checkout-creation failures, polling
   * loss, and submission errors.
   */
  onError?: (detail: ErrorDetail) => void;
}

// ─── StellarFlow global declaration ──────────────────────────────────────────

declare global {
  interface Window {
    StellarFlow?: {
      init: (selector: string) => void;
      destroy?: (selectorOrElement: string | Element) => void;
    };
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * StellarFlowCheckout renders a single instance of the StellarFlow payment
 * widget inside a scoped container. Each mounted instance gets a unique class
 * derived from React's useId(), so multiple instances on one page do not
 * interfere with each other.
 *
 * Callbacks (onPaid, onReview, onError) are stored in refs and updated on every
 * render. The registered event listeners read ref.current so they always invoke
 * the latest callback without being re-registered after a re-render.
 */
export function StellarFlowCheckout({
  apiUrl,
  fiatAmount,
  asset = 'XLM',
  label,
  onPaid,
  onReview,
  onError,
}: StellarFlowCheckoutProps): React.ReactElement {
  // useId() produces a stable, unique string per component instance.
  // We sanitise it into a valid CSS class name (no colons or other illegal chars).
  const rawId = useId();
  const instanceClass = `sf-react-mount-${rawId.replace(/[^a-zA-Z0-9-_]/g, '-')}`;

  const containerRef = useRef<HTMLDivElement>(null);

  // Store callbacks in refs so the registered listeners always read the latest
  // version without needing to be re-registered on every render.
  const onPaidRef = useRef(onPaid);
  const onReviewRef = useRef(onReview);
  const onErrorRef = useRef(onError);

  // Update refs on every render so they always point to the current callbacks.
  onPaidRef.current = onPaid;
  onReviewRef.current = onReview;
  onErrorRef.current = onError;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Forward stellarflow:paid to the onPaid prop via ref.
    const handlePaid = (e: Event) => {
      onPaidRef.current?.((e as CustomEvent<PaidDetail>).detail);
    };

    // Forward stellarflow:review to the onReview prop via ref.
    const handleReview = (e: Event) => {
      onReviewRef.current?.((e as CustomEvent<ReviewDetail>).detail);
    };

    // Forward stellarflow:error to the onError prop via ref.
    const handleError = (e: Event) => {
      onErrorRef.current?.((e as CustomEvent<ErrorDetail>).detail);
    };

    container.addEventListener('stellarflow:paid', handlePaid);
    container.addEventListener('stellarflow:review', handleReview);
    container.addEventListener('stellarflow:error', handleError);

    // Initialise the widget scoped to this instance's class selector.
    if (typeof window !== 'undefined' && window.StellarFlow?.init) {
      window.StellarFlow.init(`.${instanceClass}`);
    }

    return () => {
      container.removeEventListener('stellarflow:paid', handlePaid);
      container.removeEventListener('stellarflow:review', handleReview);
      container.removeEventListener('stellarflow:error', handleError);

      // Destroy the vanilla widget before React re-initialises it or removes
      // this container. This closes any open checkout modal and stops polling
      // and countdown timers owned by the widget instance.
      window.StellarFlow?.destroy?.(container);

      // Keep the wrapper safe with older widget bundles that do not expose
      // destroy(); the current widget destroy() also clears this container.
      while (container.firstChild) {
        container.removeChild(container.firstChild);
      }
    };
  // Callback refs deliberately stay out of this list: changing a callback
  // must not tear down an active checkout. Payment configuration changes do
  // destroy the old checkout (closing its modal) and initialise a fresh one.
  }, [apiUrl, fiatAmount, asset, label, instanceClass]);

  return (
    <div
      ref={containerRef}
      className={instanceClass}
      data-stellarflow
      data-api-url={apiUrl}
      data-fiat-amount={String(fiatAmount)}
      data-asset={asset}
      data-label={label}
    />
  );
}

export default StellarFlowCheckout;
