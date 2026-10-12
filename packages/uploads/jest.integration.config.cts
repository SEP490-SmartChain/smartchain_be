const base = require('./jest.config.cts');
module.exports = {
  ...base,
  displayName: 'uploads-integration',
  testPathIgnorePatterns: [],
  testMatch: ['**/*.integration.spec.ts'],
  testTimeout: 30000,
};
