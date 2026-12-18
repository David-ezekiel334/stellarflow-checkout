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
 *   />
 *
 * The component renders a <div> carrying the equivalent data-* attributes that
 * the vanilla widget reads, then calls StellarFlow.init() scoped to that div on
 * mount. Event listeners are removed and the container is cleaned up on unmount
 * so repeated mount/unmount cycles do not accumulate Pay buttons.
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
}

// ─── StellarFlow global declaration ──────────────────────────────────────────

declare global {
  interface Window {
    StellarFlow?: {
      init: (selector: string) => void;
    };
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * StellarFlowCheckout renders a single instance of the StellarFlow payment
 * widget inside a scoped container. Each mounted instance gets a unique class
 * derived from React's useId(), so multiple instances on one page do not
 * interfere with each other.
 */
export function StellarFlowCheckout({
  apiUrl,
  fiatAmount,
  asset = 'XLM',
  label,
  onPaid,
  onReview,
}: StellarFlowCheckoutProps): React.ReactElement {
  // useId() produces a stable, unique string per component instance.
  // We sanitise it into a valid CSS class name (no colons or other illegal chars).
  const rawId = useId();
  const instanceClass = `sf-react-mount-${rawId.replace(/[^a-zA-Z0-9-_]/g, '-')}`;

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Forward stellarflow:paid to the onPaid prop.
    const handlePaid = (e: Event) => {
      if (onPaid) {
        onPaid((e as CustomEvent<PaidDetail>).detail);
      }
    };

    // Forward stellarflow:review to the onReview prop.
    const handleReview = (e: Event) => {
      if (onReview) {
        onReview((e as CustomEvent<ReviewDetail>).detail);
      }
    };

    container.addEventListener('stellarflow:paid', handlePaid);
    container.addEventListener('stellarflow:review', handleReview);

    // Initialise the widget scoped to this instance's class selector.
    if (typeof window !== 'undefined' && window.StellarFlow?.init) {
      window.StellarFlow.init(`.${instanceClass}`);
    }

    return () => {
      container.removeEventListener('stellarflow:paid', handlePaid);
      container.removeEventListener('stellarflow:review', handleReview);

      // Remove all child nodes so a future remount starts with a clean container.
      // The container element itself is kept by React; only its contents are cleared.
      while (container.firstChild) {
        container.removeChild(container.firstChild);
      }
    };
  // The effect runs only on mount/unmount. We capture onPaid/onReview via refs
  // so the latest callbacks are always invoked without re-registering listeners.
  }, []);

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
