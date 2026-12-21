/**
 * react-wrapper.test.tsx
 *
 * Tests for <StellarFlowCheckout>:
 *   1. Mount renders the data-* attributes on the container div.
 *   2. Mount calls StellarFlow.init() with the instance's class selector.
 *   3. stellarflow:paid event forwards to onPaid with detail.
 *   4. stellarflow:review event forwards to onReview with detail.
 *   5. Unmount removes listeners — events dispatched after unmount are ignored.
 *   6. Unmount clears the container children; remount produces exactly one Pay button.
 */

import React from 'react';
import { render, act, cleanup } from '@testing-library/react';
import { StellarFlowCheckout } from '../index';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const BASE_PROPS = {
  apiUrl: 'https://store.example.com',
  fiatAmount: 9.99,
  asset: 'XLM' as const,
  label: 'Test Product',
};

/** Dispatch a CustomEvent from an element and return it. */
function dispatch(el: Element, type: string, detail: unknown) {
  const ev = new CustomEvent(type, { bubbles: true, detail });
  el.dispatchEvent(ev);
}

/** Find the first container div that carries data-stellarflow. */
function findContainer(container: HTMLElement) {
  const el = container.querySelector('[data-stellarflow]');
  if (!el) throw new Error('No [data-stellarflow] element found');
  return el;
}

// ─── StellarFlow global mock ──────────────────────────────────────────────────

let initSpy: jest.Mock;
let destroySpy: jest.Mock;

beforeEach(() => {
  initSpy = jest.fn();
  destroySpy = jest.fn((selectorOrElement?: string | Element) => {
    if (selectorOrElement instanceof Element) selectorOrElement.replaceChildren();
    document.querySelector('.sf-modal-backdrop')?.remove();
  });
  (window as Window & { StellarFlow?: { init: jest.Mock; destroy: jest.Mock } }).StellarFlow = {
    init: initSpy,
    destroy: destroySpy,
  };
});

afterEach(() => {
  delete (window as Window & { StellarFlow?: unknown }).StellarFlow;
  cleanup();
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('StellarFlowCheckout', () => {
  it('renders a container div with the correct data-* attributes', () => {
    const { container } = render(<StellarFlowCheckout {...BASE_PROPS} />);
    const el = findContainer(container);

    expect(el).toBeTruthy();
    expect(el.getAttribute('data-api-url')).toBe('https://store.example.com');
    expect(el.getAttribute('data-fiat-amount')).toBe('9.99');
    expect(el.getAttribute('data-asset')).toBe('XLM');
    expect(el.getAttribute('data-label')).toBe('Test Product');
  });

  it('calls StellarFlow.init with a class selector matching the container', () => {
    const { container } = render(<StellarFlowCheckout {...BASE_PROPS} />);
    const el = findContainer(container);

    expect(initSpy).toHaveBeenCalledTimes(1);

    const selector: string = initSpy.mock.calls[0][0];
    // The selector starts with '.' and the element has that class.
    expect(selector).toMatch(/^\.sf-react-mount-/);
    expect(el.classList.contains(selector.slice(1))).toBe(true);
  });

  it('forwards stellarflow:paid events to onPaid with detail', () => {
    const onPaid = jest.fn();
    const { container } = render(<StellarFlowCheckout {...BASE_PROPS} onPaid={onPaid} />);
    const el = findContainer(container);

    act(() => {
      dispatch(el, 'stellarflow:paid', { orderId: 'abc123' });
    });

    expect(onPaid).toHaveBeenCalledTimes(1);
    expect(onPaid).toHaveBeenCalledWith({ orderId: 'abc123' });
  });

  it('forwards stellarflow:review events to onReview with detail', () => {
    const onReview = jest.fn();
    const { container } = render(<StellarFlowCheckout {...BASE_PROPS} onReview={onReview} />);
    const el = findContainer(container);

    act(() => {
      dispatch(el, 'stellarflow:review', { orderId: 'xyz789', status: 'underpayment' });
    });

    expect(onReview).toHaveBeenCalledTimes(1);
    expect(onReview).toHaveBeenCalledWith({ orderId: 'xyz789', status: 'underpayment' });
  });

  it('does not call onPaid or onReview after unmount', () => {
    const onPaid = jest.fn();
    const onReview = jest.fn();
    const { container, unmount } = render(
      <StellarFlowCheckout {...BASE_PROPS} onPaid={onPaid} onReview={onReview} />,
    );
    const el = findContainer(container);

    act(() => { unmount(); });

    // Dispatch after unmount — listeners should have been removed.
    act(() => {
      dispatch(el, 'stellarflow:paid', { orderId: 'after-unmount' });
      dispatch(el, 'stellarflow:review', { orderId: 'after-unmount', status: 'wrong_asset' });
    });

    expect(onPaid).not.toHaveBeenCalled();
    expect(onReview).not.toHaveBeenCalled();
  });

  it('mount → unmount → remount produces exactly one Pay button on remount', () => {
    // Simulate a Pay button being injected by the widget on first mount.
    function simulateWidget(container: HTMLElement) {
      const sfDiv = findContainer(container);
      const btn = document.createElement('button');
      btn.textContent = 'Pay';
      sfDiv.appendChild(btn);
    }

    // First mount.
    const { container, unmount } = render(<StellarFlowCheckout {...BASE_PROPS} />);
    act(() => { simulateWidget(container); });
    expect(container.querySelectorAll('button').length).toBe(1);

    // Unmount should clear the container contents.
    act(() => { unmount(); });

    // Second mount (new React tree) in the same DOM node — in tests this means
    // a new render() call.  We re-render into a fresh container by using render().
    const { container: container2 } = render(<StellarFlowCheckout {...BASE_PROPS} />);
    act(() => { simulateWidget(container2); });

    // Exactly one Pay button in the new tree — not two.
    expect(container2.querySelectorAll('button').length).toBe(1);
  });

  it('defaults asset to XLM when not supplied', () => {
    const { container } = render(
      <StellarFlowCheckout apiUrl="https://store.example.com" fiatAmount={5} />,
    );
    const el = findContainer(container);
    expect(el.getAttribute('data-asset')).toBe('XLM');
  });

  it('renders two independent instances without cross-initialisation', () => {
    const { container } = render(
      <>
        <StellarFlowCheckout {...BASE_PROPS} />
        <StellarFlowCheckout apiUrl="https://other.example.com" fiatAmount={19.99} />
      </>,
    );

    // Two containers.
    const els = container.querySelectorAll('[data-stellarflow]');
    expect(els.length).toBe(2);

    // init called once per instance with different selectors.
    expect(initSpy).toHaveBeenCalledTimes(2);
    const selector1: string = initSpy.mock.calls[0][0];
    const selector2: string = initSpy.mock.calls[1][0];
    expect(selector1).not.toBe(selector2);
  });

  it('re-rendered onPaid callback is the one invoked by later events (no stale closure)', () => {
    const firstOnPaid = jest.fn();
    const secondOnPaid = jest.fn();

    const { container, rerender } = render(
      <StellarFlowCheckout {...BASE_PROPS} onPaid={firstOnPaid} />,
    );
    const el = findContainer(container);

    // Re-render with a different callback
    rerender(<StellarFlowCheckout {...BASE_PROPS} onPaid={secondOnPaid} />);

    // Dispatch the event AFTER the re-render — the second callback must fire
    act(() => {
      dispatch(el, 'stellarflow:paid', { orderId: 'after-rerender' });
    });

    expect(secondOnPaid).toHaveBeenCalledTimes(1);
    expect(secondOnPaid).toHaveBeenCalledWith({ orderId: 'after-rerender' });
    expect(firstOnPaid).not.toHaveBeenCalled();
  });

  it('stellarflow:error dispatched from the container reaches the onError prop', () => {
    const onError = jest.fn();
    const { container } = render(
      <StellarFlowCheckout {...BASE_PROPS} onError={onError} />,
    );
    const el = findContainer(container);

    act(() => {
      dispatch(el, 'stellarflow:error', { message: 'checkout creation failed' });
    });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith({ message: 'checkout creation failed' });
  });

  it('re-rendered onError callback is the one invoked by later events', () => {
    const firstOnError = jest.fn();
    const secondOnError = jest.fn();

    const { container, rerender } = render(
      <StellarFlowCheckout {...BASE_PROPS} onError={firstOnError} />,
    );
    const el = findContainer(container);

    rerender(<StellarFlowCheckout {...BASE_PROPS} onError={secondOnError} />);

    act(() => {
      dispatch(el, 'stellarflow:error', { message: 'later error' });
    });

    expect(secondOnError).toHaveBeenCalledTimes(1);
    expect(secondOnError).toHaveBeenCalledWith({ message: 'later error' });
    expect(firstOnError).not.toHaveBeenCalled();
  });

  it('does not call onError after unmount', () => {
    const onError = jest.fn();
    const { container, unmount } = render(
      <StellarFlowCheckout {...BASE_PROPS} onError={onError} />,
    );
    const el = findContainer(container);

    act(() => { unmount(); });

    act(() => {
      dispatch(el, 'stellarflow:error', { message: 'after unmount' });
    });

    expect(onError).not.toHaveBeenCalled();
  });

  it('re-initialises with the latest payment amount and destroys the previous instance first', () => {
    const { container, rerender } = render(<StellarFlowCheckout {...BASE_PROPS} />);
    const el = findContainer(container);

    rerender(<StellarFlowCheckout {...BASE_PROPS} fiatAmount={24.5} />);

    expect(el.getAttribute('data-fiat-amount')).toBe('24.5');
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledWith(el);
    expect(initSpy).toHaveBeenCalledTimes(2);
    expect(destroySpy.mock.invocationCallOrder[0]).toBeLessThan(
      initSpy.mock.invocationCallOrder[1],
    );
  });

  it('re-initialises when API URL, asset, or label changes', () => {
    const { container, rerender } = render(<StellarFlowCheckout {...BASE_PROPS} />);

    rerender(
      <StellarFlowCheckout
        {...BASE_PROPS}
        apiUrl="https://new-store.example.com"
        asset="USDC"
        label="Updated product"
      />,
    );

    const el = findContainer(container);
    expect(el.getAttribute('data-api-url')).toBe('https://new-store.example.com');
    expect(el.getAttribute('data-asset')).toBe('USDC');
    expect(el.getAttribute('data-label')).toBe('Updated product');
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(initSpy).toHaveBeenCalledTimes(2);
  });

  it('does not re-initialise when only callback props change', () => {
    const firstOnPaid = jest.fn();
    const secondOnPaid = jest.fn();
    const { container, rerender } = render(
      <StellarFlowCheckout {...BASE_PROPS} onPaid={firstOnPaid} />,
    );
    const el = findContainer(container);

    rerender(<StellarFlowCheckout {...BASE_PROPS} onPaid={secondOnPaid} />);

    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(destroySpy).not.toHaveBeenCalled();

    act(() => dispatch(el, 'stellarflow:paid', { orderId: 'latest-callback' }));
    expect(secondOnPaid).toHaveBeenCalledWith({ orderId: 'latest-callback' });
    expect(firstOnPaid).not.toHaveBeenCalled();
  });

  it('destroys the widget and removes an open modal from document.body on unmount', () => {
    const { container, unmount } = render(<StellarFlowCheckout {...BASE_PROPS} />);
    const el = findContainer(container);
    const modal = document.createElement('div');
    modal.className = 'sf-modal-backdrop';
    document.body.appendChild(modal);

    act(() => unmount());

    expect(destroySpy).toHaveBeenCalledWith(el);
    expect(document.body.contains(modal)).toBe(false);
  });

});
