#!/usr/bin/env node
/**
 * verify_widget_sri.js
 *
 * Dependency-free verification that the shipped widget artefacts are in sync:
 *
 *   1. packages/widget/dist/stellarflow-widget.js — the esbuild IIFE bundle
 *      produced by `npm run build` (packages/widget/scripts/build.js).
 *   2. packages/widget/dist/stellarflow-widget.manifest.json — the SRI digest
 *      and byte size the build recorded for that bundle.
 *   3. packages/demo/public/stellarflow-widget.js — the postbuild copy of the
 *      bundle that the demo page serves.
 *
 * The script recomputes the sha384 base64 digest and the byte length of the
 * dist bundle and fails (exit 1) when either differs from the manifest, or
 * when the demo copy is not byte-identical to the dist bundle. Expected and
 * computed values are printed on every failure so the diff is actionable.
 *
 * Run it after `npm run build`:
 *   node scripts/verify_widget_sri.js     (also: npm run verify:sri)
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const distBundlePath = path.join(repoRoot, 'packages/widget/dist/stellarflow-widget.js');
const manifestPath = path.join(repoRoot, 'packages/widget/dist/stellarflow-widget.manifest.json');
const demoCopyPath = path.join(repoRoot, 'packages/demo/public/stellarflow-widget.js');

function fail(message) {
  console.error(`verify:sri FAILED: ${message}`);
  process.exitCode = 1;
}

function sha384Sri(buf) {
  return `sha384-${crypto.createHash('sha384').update(buf).digest('base64')}`;
}

if (!fs.existsSync(distBundlePath)) {
  fail(`dist bundle not found at ${path.relative(repoRoot, distBundlePath)} — run \`npm run build\` first.`);
  process.exit(process.exitCode || 0);
}
if (!fs.existsSync(manifestPath)) {
  fail(`manifest not found at ${path.relative(repoRoot, manifestPath)} — run \`npm run build\` first.`);
  process.exit(process.exitCode || 0);
}

const bundle = fs.readFileSync(distBundlePath);
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const computedSri = sha384Sri(bundle);
const computedSize = bundle.length;

let ok = true;

// ── SRI digest ───────────────────────────────────────────────────────────────
if (manifest.sri !== computedSri) {
  ok = false;
  fail(
    `bundle digest does not match the manifest.\n` +
    `    expected (manifest): ${manifest.sri}\n` +
    `    computed (bundle):   ${computedSri}\n` +
    `    rebuild with \`npm run build\` so the manifest tracks the bundle bytes.`
  );
}

// ── Recorded size ────────────────────────────────────────────────────────────
if (manifest.size !== computedSize) {
  ok = false;
  fail(
    `bundle size does not match the manifest.\n` +
    `    expected (manifest): ${manifest.size} bytes\n` +
    `    computed (bundle):   ${computedSize} bytes`
  );
}

// ── Demo public copy equality ────────────────────────────────────────────────
if (!fs.existsSync(demoCopyPath)) {
  ok = false;
  fail(
    `demo copy not found at ${path.relative(repoRoot, demoCopyPath)} — ` +
    `the widget postbuild hook copies the bundle there during \`npm run build\`.`
  );
} else {
  const demoCopy = fs.readFileSync(demoCopyPath);
  if (!demoCopy.equals(bundle)) {
    ok = false;
    fail(
      `demo public copy is not byte-identical to the dist bundle.\n` +
      `    dist bundle: ${computedSize} bytes, sri ${computedSri}\n` +
      `    demo copy:   ${demoCopy.length} bytes, sri ${sha384Sri(demoCopy)}\n` +
      `    rebuild with \`npm run build\` to refresh the postbuild copy.`
    );
  }
}

if (ok) {
  console.log(
    `verify:sri OK — ${path.relative(repoRoot, distBundlePath)} (${computedSize} bytes, ${computedSri}); ` +
    `manifest and ${path.relative(repoRoot, demoCopyPath)} copy match.`
  );
}
