# Good first issues

One ready-to-paste GitHub issue. Create it via the GitHub Issues UI and apply
the `complexity: medium` label as noted.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the development workflow before picking
it up.

---

## Issue 1 — React wrapper for the StellarFlow widget

**Status: Implemented** — `packages/react` ships `<StellarFlowCheckout>` as of this commit.

**Labels:** `enhancement`, `complexity: medium`

**Title:** `feat: React wrapper component for @stellarflow/widget`

### Background

`@stellarflow/widget` is a vanilla-JS embeddable widget initialised through
`StellarFlow.init()` and `data-*` attributes. Teams building a storefront in React
had to wire that initialisation into a component lifecycle by hand. The
`<StellarFlowCheckout>` component in `packages/react` provides a first-class React API
without duplicating any payment logic.

### What was built

A new `packages/react` workspace package exporting a single `<StellarFlowCheckout>`
React component that wraps the existing widget.

**Props:**

| Prop | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `apiUrl` | `string` | ✓ | — | Base URL of your StellarFlow server |
| `fiatAmount` | `number` | ✓ | — | Amount in fiat the customer pays |
| `asset` | `'XLM' \| 'USDC'` | | `'XLM'` | Stellar asset to request |
| `label` | `string` | | — | Human-readable widget label |
| `onPaid` | `(detail: PaidDetail) => void` | | — | Fires on `stellarflow:paid` |
| `onReview` | `(detail: ReviewDetail) => void` | | — | Fires on `stellarflow:review` |
| `onError` | `(detail: ErrorDetail) => void` | | — | Fires on `stellarflow:error` |

**Design decisions:**

- The component renders a `<div>` carrying the equivalent `data-*` attributes plus a
  stable per-instance class (`sf-react-mount-<useId>`), and on mount calls
  `StellarFlow.init('.sf-react-mount-<id>')` so only this instance is initialised.
- `stellarflow:paid` and `stellarflow:review` DOM events bubbling from the container
  are forwarded to `onPaid`/`onReview` props with the event's `detail`.
- On unmount the component removes its listeners and clears its container node so
  repeated mounts do not accumulate Pay buttons.
- `react` and `react-dom` are peer dependencies only; the package adds no server or
  payment code and does not import `@stellarflow/server`.

### Acceptance criteria (all met)

- [x] `packages/react` builds and exports `StellarFlowCheckout` with typed props.
- [x] Mounting renders exactly one widget Pay button inside the component's container.
- [x] `onPaid(detail)` fires when a `stellarflow:paid` event is dispatched from the container, and `onReview(detail)` fires for `stellarflow:review`.
- [x] Unmount removes the container's children and its listeners; a remount produces exactly one Pay button again.
- [x] The widget's vanilla-JS behaviour and its existing tests are unchanged.
- [x] Root `npm run lint`, `npm run typecheck`, and `npm test` all pass.
- [x] Running the React suite alone (`cd packages/react && npm test`) passes.
- [x] `onError(detail)` fires when a `stellarflow:error` event is dispatched from the container.
- [x] Re-rendered callbacks are always the ones invoked by later events (no stale closure via refs).

### Files touched

- `packages/react/package.json` — workspace package, `react`/`react-dom` as peer dependencies
- `packages/react/tsconfig.json` — composite tsconfig with JSX support
- `packages/react/jest.config.js` — jsdom environment
- `packages/react/src/index.tsx` — `<StellarFlowCheckout>` component
- `packages/react/src/tests/react-wrapper.test.tsx` — 8 tests covering mount, events, unmount, and remount
- Root `package.json` — lint glob extended to `packages/react/src/**/*.tsx`
- Root `jest.config.js` — `packages/react` added to projects list
- `.eslintrc.json` — TSX override added
- `tsconfig.json` — `packages/react` added to project references

### References

- [`packages/react/src/index.tsx`](../packages/react/src/index.tsx) — component source
- [`packages/widget/src/widget.js`](../packages/widget/src/widget.js) — the widget being wrapped
- [React useEffect docs](https://react.dev/reference/react/useEffect)
