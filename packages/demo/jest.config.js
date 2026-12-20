/** @type {import('jest').Config} */
module.exports = {
  displayName: 'demo',
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '../..',
  testMatch: ['<rootDir>/packages/demo/src/**/*.test.ts'],
  collectCoverageFrom: [
    'packages/demo/src/**/*.ts',
    '!packages/demo/src/**/*.d.ts',
    '!packages/demo/src/**/__tests__/**',
  ],
  transformIgnorePatterns: [
    '/node_modules/(?!(uint8array-extras|@exodus/bytes|@noble/ed25519|@noble/hashes|eventsource)/)',
  ],
  moduleNameMapper: {
    '^@stellarflow/core$': '<rootDir>/packages/core/src/index.ts',
    '^@stellarflow/server$': '<rootDir>/packages/server/src/index.ts',
    '^uint8array-extras$': '<rootDir>/node_modules/uint8array-extras/index.js',
    '^@exodus/bytes/(.*)$': '<rootDir>/node_modules/@exodus/bytes/$1',
    '^@noble/ed25519$': '<rootDir>/node_modules/@noble/ed25519/index.js',
    '^@noble/hashes/(.*)$': '<rootDir>/node_modules/@noble/hashes/$1',
    '^eventsource$': '<rootDir>/jest-shims/eventsource-stub.cjs',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      diagnostics: true,
      tsconfig: {
        target: 'ES2020',
        lib: ['ES2020'],
        strict: true,
        esModuleInterop: true,
        paths: {
          '@stellarflow/core': ['packages/core/src/index.ts'],
          '@stellarflow/server': ['packages/server/src/index.ts'],
        },
      },
    }],
    '^.+\\.m?js$': 'babel-jest',
  },
  // Floor: a few points below measured (65/66/40/65 as of 2026-12-20).
  // The demo package wires real server/core classes into Express; the
  // untested remainder is startup logging in server.ts and the Horizon
  // listener bootstrap, which Jest does not exercise.
  coverageThreshold: {
    global: {
      statements: 61,
      branches: 61,
      functions: 35,
      lines: 61,
    },
  },
};
