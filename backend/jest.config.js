'use strict';

module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testPathIgnorePatterns: ['/node_modules/', '/tests/helpers/'],
  globalSetup: '<rootDir>/tests/global-setup.js',
  globalTeardown: '<rootDir>/tests/global-teardown.js',
  setupFiles: ['<rootDir>/tests/setup-env.js'],
  // Records real responses for the API documentation, only during `npm run docs:examples`.
  setupFilesAfterEnv: ['<rootDir>/tests/helpers/recordExamples.js'],
  collectCoverageFrom: ['src/**/*.js', '!src/server.js'],
  // `npm run test:coverage` fails if coverage drops below what Phase 17 reached
  // (95% of lines, 76% of branches), with a small margin.
  coverageThreshold: { global: { statements: 90, branches: 74, functions: 93, lines: 93 } },
  clearMocks: true,
  testTimeout: 30_000,
};
