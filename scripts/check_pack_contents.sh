#!/usr/bin/env bash
# check_pack_contents.sh
#
# Runs npm pack --dry-run for each publishable workspace from the repository
# root and asserts that:
#   1. Every entry in the manifest's "files" whitelist appears in the archive listing.
#   2. The widget archive does NOT contain the build scripts directory (scripts/).
#
# Exit 1 on the first failure with a human-readable message.
# Exit 0 when all four workspaces pass.
#
# Usage:
#   bash scripts/check_pack_contents.sh
#
# Run after `npm run build` so the dist artefacts exist.

set -euo pipefail

PASS=0
FAIL=0

check_workspace() {
  local workspace="$1"
  local package_dir="$2"
  shift 2
  local required_patterns=("$@")

  echo ""
  echo "── $workspace ──────────────────────────────────────────────"

  # Capture dry-run output (npm prints to stdout with --dry-run)
  local listing
  listing=$(npm pack --dry-run --workspace "$workspace" 2>&1)

  echo "$listing" | grep -E "^npm notice [0-9]" || true  # show file lines

  local failed=0

  # 1. Check that each required pattern appears in the listing.
  for pattern in "${required_patterns[@]}"; do
    if echo "$listing" | grep -qF "$pattern"; then
      echo "  ✓ found: $pattern"
    else
      echo "  ✗ MISSING from archive: $pattern  (declared in \"files\")"
      failed=1
    fi
  done

  # 2. For the widget only: assert scripts/ is absent.
  if [[ "$workspace" == "@stellarflow/widget" ]]; then
    if echo "$listing" | grep -qE "scripts/"; then
      echo "  ✗ FORBIDDEN: archive contains scripts/ — build tooling must not be published"
      failed=1
    else
      echo "  ✓ scripts/ absent from widget archive"
    fi
  fi

  if [[ $failed -eq 0 ]]; then
    echo "  → $workspace OK"
    PASS=$((PASS + 1))
  else
    echo "  → $workspace FAILED"
    FAIL=$((FAIL + 1))
  fi
}

# ─── Core ─────────────────────────────────────────────────────────────────────
check_workspace "@stellarflow/core" "packages/core" \
  "dist/" \
  "README.md" \
  "LICENSE"

# ─── Server ───────────────────────────────────────────────────────────────────
check_workspace "@stellarflow/server" "packages/server" \
  "dist/" \
  "README.md" \
  "LICENSE"

# ─── Widget ───────────────────────────────────────────────────────────────────
check_workspace "@stellarflow/widget" "packages/widget" \
  "dist/stellarflow-widget.js" \
  "dist/stellarflow-widget.manifest.json"

# ─── React ────────────────────────────────────────────────────────────────────
check_workspace "@stellarflow/react" "packages/react" \
  "dist/" \
  "README.md" \
  "LICENSE"

# ─── Summary ──────────────────────────────────────────────────────────────────
echo ""
echo "════════════════════════════════════════"
echo "Pack contents check: $PASS passed, $FAIL failed"
echo "════════════════════════════════════════"

if [[ $FAIL -gt 0 ]]; then
  echo ""
  echo "One or more workspaces failed the pack contents check."
  echo "Ensure 'npm run build' has run and that the files listed in each"
  echo "package.json \"files\" field exist in the dist/ directory."
  exit 1
fi

exit 0
