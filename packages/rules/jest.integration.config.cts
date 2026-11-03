const base = require('./jest.config.cts');
module.exports = {
  ...base,
  displayName: 'rules-integration',
  testPathIgnorePatterns: [],
  testMatch: ['**/*.integration.spec.ts'],
  testTimeout: 30000,
};
