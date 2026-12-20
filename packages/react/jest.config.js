/** @type {import('jest').Config} */
module.exports = {
  displayName: 'react',
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  // rootDir at workspace root so paths resolve correctly
  rootDir: '../..',
  testMatch: ['<rootDir>/packages/react/src/**/*.test.tsx', '<rootDir>/packages/react/src/**/*.test.ts'],
  collectCoverageFrom: [
    'packages/react/src/**/*.{ts,tsx}',
    '!packages/react/src/**/*.d.ts',
    '!packages/react/src/tests/**',
  ],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      diagnostics: true,
      tsconfig: {
        target: 'ES2020',
        lib: ['ES2020', 'DOM'],
        strict: true,
        esModuleInterop: true,
        jsx: 'react-jsx',
      },
    }],
  },
  moduleNameMapper: {
    // Widget ships as a vanilla JS file; mock it so tests don't need the full build
    '^@stellarflow/widget$': '<rootDir>/packages/react/src/tests/__mocks__/stellarflow-widget.js',
  },
  // Floor: a few points below measured (97/80/100/100 as of 2026-12-20).
  // Prevents regressions while tolerating minor fluctuation.
  coverageThreshold: {
    global: {
      statements: 94,
      branches: 76,
      functions: 96,
      lines: 96,
    },
  },
};
