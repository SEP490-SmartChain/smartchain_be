module.exports = {
  displayName: 'iam',
  testPathIgnorePatterns: ['\\.integration\\.spec\\.ts$'],
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  // @orca/shared DTOs use class-validator/transform decorators at import time.
  setupFiles: ['reflect-metadata'],
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: '../../coverage/packages/iam',
};
