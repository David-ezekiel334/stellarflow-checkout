# Contributing to StellarFlow Checkout

Thank you for your interest in contributing. This repository welcomes contributions from the community. 

## Before you start

- Check [existing issues](https://github.com/joshuaodoh122-hub/stellarflow-checkout/issues) to avoid duplicate work.
- For large changes, open an issue first to discuss the approach before writing code.
- All contributions must maintain the non-custodial invariant: **no code path may hold, pool, or have signing authority over customer or merchant funds.**

## Issue granularity guide

When opening or picking up issues, use this rough size guide:

| Label | Scope | Examples |
|-------|-------|---------|
| `complexity: trivial` | Isolated util, config, or doc | Fix a typo in ARCHITECTURE.md, add a helper function, update a type |
| `complexity: medium` | A working feature end-to-end | Add a new `PriceSource` adapter, add SQLite session store, add SSE endpoint for real-time status |
| `complexity: high` | New integration or security-sensitive subsystem | Shopify plugin, Reflector oracle integration, webhook HMAC signing |

## Development setup

```bash
git clone https://github.com/joshuaodoh122-hub/stellarflow-checkout.git
cd stellarflow-checkout
npm install
npm run build
npm test
```

## Workflow

1. Fork the repository
2. Create a branch: `git checkout -b feature/your-feature-name`
3. Make your changes
4. Run checks: `npm run lint && npm run typecheck && npm test`
5. Commit with a descriptive message
6. Push and open a pull request against `main`

## Automated dependency updates

Dependabot is configured in `.github/dependabot.yml` to open weekly update
proposals for three ecosystems:

- **npm** — minor and patch updates are grouped into one proposal per week so
  the full workspace moves together. Major-version proposals arrive separately.
- **Cargo** — weekly proposals for the `contracts/escrow` crate. The
  `soroban-sdk` and `ed25519-dalek` pins are excluded from major-version
  proposals because bumping them requires deliberate testing of the WASM build
  and contract behaviour.
- **GitHub Actions** — weekly proposals for the action tags pinned in
  `.github/workflows/`.

**Before merging a Dependabot proposal:**
- All CI checks (`lint`, `typecheck`, `test`, `build`, `verify:sri`,
  `check_claims`) must pass.
- Ecosystems that commit a lockfile (`Cargo.lock`) must include the updated
  lockfile in the proposal. Do not merge a Cargo update that drops the lockfile.
- Add a dated `CHANGELOG.md` entry under `## [Unreleased]` noting which
  dependency moved and why the update is safe.

## Code standards

- TypeScript strict mode is required for all `core` and `server` code.
- New features in `core` and `server` require tests.
- The memo-matching and idempotency logic (`core/src/memo-matcher.ts`) is especially sensitive — any change there requires full test coverage of the affected paths.
- Do not introduce framework dependencies into `@stellarflow/widget` — it must remain vanilla JS.
- Match existing code style (ESLint config is in `.eslintrc.json`).

## Good first issues

One issue is open for contribution right now. Full details (acceptance criteria,
files to touch) are in [docs/good-first-issues.md](docs/good-first-issues.md).

- **React wrapper** (`complexity: medium`) — the `<StellarFlowCheckout>` component is
  already implemented in `packages/react`; see
  [docs/good-first-issues.md](docs/good-first-issues.md) for the full implementation
  notes and remaining extension opportunities.

Pick it up by opening a GitHub issue, then follow the workflow above.

## Roadmap ideas (not open for contribution yet)

These are tracked ideas for future versions. They are not currently filed as open
issues and are not ready for community contributions — check back for updates.

- Email review notifications — alternative to webhooks for solo merchants
- Merchant review dashboard — simple HTML page listing flagged payments
- WooCommerce plugin
- Shopify plugin
- Automated refund tooling — CLI for merchants to issue refunds without server keys

## Testing

Tests use Jest. Run the full suite with:

```bash
npm test
```

Run a specific package:

```bash
cd packages/core && npm test
cd packages/server && npm test
```

Run with coverage:

```bash
npm run test:coverage
```

Run the Rust/Soroban contract unit tests (requires Rust toolchain with `wasm32v1-none` target):

```bash
npm run test:contracts
# equivalent to: cargo test --manifest-path contracts/escrow/Cargo.toml --locked
```

Run the claims audit checker:

```bash
bash scripts/check_claims.sh
# Verifies every VERIFIED row in docs/claims-audit.md has a named test that
# exists in the test files. Exits 1 if any named test cannot be found.
```

### Dependency audits (CI gates)

Two audit gates run in CI and must stay green:

- **npm production audit** — `node scripts/audit_prod_deps.mjs` (also `npm run audit:prod`) runs `npm audit --omit=dev --audit-level=high --json`, parses the result, and fails on any HIGH or CRITICAL advisory that affects a production dependency outside the allowlist documented in the script header. Dependabot (`.github/dependabot.yml`) proposes weekly updates for npm, Cargo, and GitHub Actions; landing them keeps this gate quiet. If an advisory has no compatible fix, prefer a root `package.json` `overrides` entry with a comment over lowering the gate; use the script's allowlist only when no override is safe (the current single entry is the zod advisory reached through `@creit.tech/stellar-wallets-kit`, which pins zod 3.x APIs inside the shipped widget bundle).
- **cargo audit** — `npm run audit:contracts` (also run directly in `.github/workflows/contracts.yml` via `cargo audit --file contracts/escrow/Cargo.lock --ignore RUSTSEC-2026-0387 --ignore RUSTSEC-2026-0620`) fails on any RustSec vulnerability against the committed contract lockfile that is not in the two-entry ignore list documented in the workflow. The ignored advisories (`crypto-bigint` 0.5.5, `curve25519-dalek` 4.1.3) sit inside the host-side `ed25519-dalek "=2.2.0"` pin that Cargo.toml documents as load-bearing; they become actionable when the Soroban host pins move, at which point the flags should be deleted. Unmaintained/unsound/yanked crate notices are printed by cargo audit but do not gate, because the Soroban SDK pins several legacy host-side crates deliberately.

Both gates exit non-zero when they find a gating advisory, so a red job means a real finding — CI does not merely log the reports.

### Coverage floors

Every Jest project that carries tests now sets `coverageThreshold.global` in its `jest.config.js`: `core`, `server`, `widget`, `react`, and `demo`. `npm run test:coverage` fails when any project drops below its floor. The floors sit a few points below the measured coverage at the time they were set, so ordinary refactoring does not trip them — a genuine coverage regression does. When you add a new package with tests, measure its coverage (`npx jest --config packages/<name>/jest.config.js --coverage`) and set a floor the same way; do not lower an existing floor without stating the measured coverage before and after in the PR description.

The memo-matching logic in `core/src/memo-matcher.ts` must maintain high test coverage. Do not reduce coverage below what is currently passing CI.

## Pull request checklist

- [ ] `npm run lint` passes with no errors
- [ ] `npm run typecheck` passes with no errors
- [ ] `npm test` passes
- [ ] `npm run build` and `npm run verify:sri` pass whenever anything under
      `packages/widget/src/` (or its build config) changed. The build
      regenerates `packages/widget/dist/stellarflow-widget.js`, its SRI
      manifest, and the postbuild copy at
      `packages/demo/public/stellarflow-widget.js`; `verify:sri` fails if the
      manifest digest/size or the demo copy drifts from the freshly built
      bundle.
- [ ] Changing widget source requires rebuilding so the demo page's pinned
      `integrity` attribute and the manifest stay in sync. After rebuilding,
      copy the `sri` value from
      `packages/widget/dist/stellarflow-widget.manifest.json` into the
      `<script src="/stellarflow-widget.js" integrity="…">` tag in
      `packages/demo/public/index.html`. That pin refresh stays a manual step on
      purpose — nothing rewrites the page automatically — so a stale pin makes
      the browser reject the script under SRI; `npm run verify:sri` catches the
      bundle/manifest/demo-copy drift, not a stale page pin.
- [ ] New features have tests
- [ ] Security-sensitive changes are noted in the PR description
- [ ] Non-custodial invariant is maintained
- [ ] Testnet is still the default in all examples
- [ ] A dated, reasoned entry has been added to `CHANGELOG.md` under `## [Unreleased]`
      as `### YYYY-MM-DD — <branch name>` with: **Changes** (files and what),
      **Why** (the concrete defect or inaccuracy being fixed), **Tests** (exact commands
      and real results), **Limits** (what the tests do not prove)
- [ ] `bash scripts/check_claims.sh` passes (or new claims in `docs/claims-audit.md` have
      been added for any new behavioural claim introduced by this PR)
- [ ] `npm run audit:prod` passes (no HIGH/CRITICAL production npm advisory outside
      the documented allowlist in `scripts/audit_prod_deps.mjs`)
- [ ] `npm run test:coverage` passes, including every package's `coverageThreshold` floors
      in `packages/*/jest.config.js`

## Release checklist

Publishing is a manual maintainer action performed outside CI. No workflow
credentials are needed and no CI step ever publishes anything.

When preparing a release for one or more packages:

1. **Bump versions.** Update `version` in each changed package's `package.json`.
   Keep all published packages on the same version string (they are released
   together as a set). Do not change the root `package.json` version.

2. **Write a changelog entry.** Add a dated `### YYYY-MM-DD — release vX.Y.Z`
   section under `## [Unreleased]` in `CHANGELOG.md` listing what changed and
   why, following the format used by other entries in that file.

3. **Build.** From the repository root:
   ```bash
   npm run build
   ```

4. **Verify the archive contents locally.** From the repository root:
   ```bash
   bash scripts/check_pack_contents.sh
   ```
   This runs `npm pack --dry-run` for `@stellarflow/core`, `@stellarflow/server`,
   `@stellarflow/widget`, and `@stellarflow/react`, and fails if any declared
   `files` entry is absent from the archive or if the widget archive contains its
   `scripts/` build directory. Fix any failures before proceeding.

5. **Open a PR and merge.** The CI `Pack dry-run contents check` step runs the
   same script automatically. All existing checks (`lint`, `typecheck`, `test`,
   `build`, `verify:sri`, `check_claims`) must also pass.

6. **Publish from the workspace.** After the PR merges, a maintainer runs:
   ```bash
   cd packages/<name> && npm publish
   ```
   for each changed package, or from the root with the `--workspace` flag:
   ```bash
   npm publish --workspace packages/core
   npm publish --workspace packages/server
   npm publish --workspace packages/widget
   npm publish --workspace packages/react
   ```
   All four packages carry `"publishConfig": { "access": "public" }`, so no
   extra flags are needed for scoped public publication.

## Code of Conduct

This project follows the [Contributor Covenant 2.1 Code of Conduct](CODE_OF_CONDUCT.md).
By participating you agree to abide by its terms.

## Questions

Open a [GitHub Discussion](https://github.com/joshuaodoh122-hub/stellarflow-checkout/discussions) for questions that aren't bug reports or feature requests.

---

## Rust/Soroban contract setup

**Read this before scaffolding the escrow contract (or any future Soroban crate) in this repo.**

This repo is about to gain its first Rust/Soroban crate. The following are easy-to-miss
mistakes when setting up a new Rust project inside a JS/TS monorepo. Each one has caused
real CI failures in Soroban-adjacent projects that were hard to diagnose after the fact.

### 1. Commit `Cargo.lock` — never add it to `.gitignore`

A Soroban smart contract is a **binary/deployable artifact**, not a library intended for
downstream consumption with version-range flexibility. Reproducible builds require the
lockfile. Without it, CI resolves dependencies fresh on every run — and if an upstream
crate publishes a new version that breaks your build, CI fails in a way that does not
reproduce locally (where a stale local lockfile masks the same issue).

The current `.gitignore` in this repo is pure JS/TS and correctly has no Rust entries.
Keep it that way. When you run `cargo new` or copy a Soroban template, the default
`.gitignore` that Cargo generates **does include `Cargo.lock`** (as would be appropriate
for a library). **Check before committing anything and remove that line if it is present.**

### 2. Audit the template `.gitignore` before your first commit

Steps:
1. `cargo new contracts/escrow` (or wherever the crate lives)
2. `cat contracts/escrow/.gitignore` — look for `Cargo.lock`
3. If present, delete that line. Then `git add Cargo.lock` alongside your first
   `Cargo.toml` commit.

### 3. Pin dependencies with known version-range problems

Pin explicitly in `Cargo.toml` with a comment rather than discovering it later through a
failed CI run. In particular:

`soroban-env-host` has historically had a loose `>=2.0.0` constraint on `ed25519-dalek`
that can resolve to the 3.x series, which has a breaking API change. Some versions of
`soroban-sdk` pull in `soroban-env-host` transitively. **Verify the current upstream state
before assuming this is already fixed** — it may be resolved by the time you read this, but
it may not be. If you see `ed25519-dalek` in your lock file at 3.x and the build fails with
an API error, this is the cause. Fix by adding an explicit upper-bound pin:

```toml
# Explicit upper bound: soroban-env-host's >=2.0.0 constraint can resolve to
# ed25519-dalek 3.x which has a breaking API. Pin to <3 until upstream fixes the
# constraint. Remove this pin once soroban-env-host publishes a version that
# requires >=3 explicitly.
ed25519-dalek = "=2.1.1"
```

Verify `soroban-sdk` version compatibility at https://github.com/stellar/rs-soroban-sdk
before choosing a `soroban-sdk` version to pin.

### 4. CI Rust job path hygiene

Do **not** add `working-directory` to a CI job unless the crate genuinely lives in a
subdirectory — and if you do, verify the path exists before considering CI "done."

A common failure mode: you write a CI YAML with `working-directory: contracts/escrow`
before the directory exists, or after renaming it. The job looks correct on paper but
fails on the first run with a confusing "no such file or directory" or "no Cargo.toml
found" error. Local commands run from wherever you are and don't expose the mismatch.

Before marking CI as done:
1. Confirm the actual path of `Cargo.toml` relative to the repo root.
2. Check the `working-directory` in every Rust CI step matches it exactly.
3. Push a branch and verify the CI run passes — do not assume it will.

