/**
 * example-guard.test.ts
 *
 * Verifies that docs/examples/plain-html/index.html contains all required
 * integration attributes so the example stays in sync with the widget API.
 *
 * These checks act as a contract between the documentation examples and the
 * implementation: if someone removes a required attribute from the HTML
 * template this test fails immediately in CI.
 */

import * as fs from 'fs';
import * as path from 'path';

// Resolve relative to the repo root regardless of where Jest is invoked from.
const HTML_PATH = path.resolve(
  __dirname,
  '../../../../docs/examples/plain-html/index.html',
);

describe('docs/examples/plain-html/index.html', () => {
  let html: string;

  beforeAll(() => {
    html = fs.readFileSync(HTML_PATH, 'utf8');
  });

  it('contains data-stellarflow attribute', () => {
    expect(html).toContain('data-stellarflow');
  });

  it('contains data-api-url attribute', () => {
    expect(html).toContain('data-api-url');
  });

  it('contains data-fiat-amount attribute', () => {
    expect(html).toContain('data-fiat-amount');
  });

  it('contains data-asset attribute', () => {
    expect(html).toContain('data-asset');
  });

  it('contains integrity attribute on the script tag', () => {
    expect(html).toContain('integrity');
  });

  it('contains crossorigin attribute on the script tag', () => {
    expect(html).toContain('crossorigin');
  });
});
