module.exports = {
  displayName: 'inventory',
  // CI always exercises these in inventory:integration (serial, 30s timeout).
  // Keep database fixture mutations out of the parallel/default-timeout unit target.
  testPathIgnorePatterns: ['\\.integration\\.spec\\.ts$'],
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: '../../coverage/packages/inventory',
};
