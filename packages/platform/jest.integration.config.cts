const base = require('./jest.config.cts');
module.exports = {
  ...base,
  displayName: 'platform-integration',
  testPathIgnorePatterns: [],
  testMatch: ['**/*.integration.spec.ts'],
  testTimeout: 30000,
};
