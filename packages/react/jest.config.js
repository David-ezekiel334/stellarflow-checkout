/** @type {import('jest').Config} */
module.exports = {
  displayName: 'react',
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  // rootDir at workspace root so paths resolve correctly
  rootDir: '../..',
  testMatch: ['<rootDir>/packages/react/src/**/*.test.tsx', '<rootDir>/packages/react/src/**/*.test.ts'],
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
};
