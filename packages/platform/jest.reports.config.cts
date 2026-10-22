module.exports = {
  displayName: 'platform-reports-integration',
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  testMatch: ['**/report-*.integration.spec.ts'],
  testPathIgnorePatterns: [],
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'js'],
};
