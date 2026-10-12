module.exports = {
  displayName: 'billing',
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  maxWorkers: 1,
  setupFiles: ['reflect-metadata'],
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'js'],
  coverageDirectory: '../../coverage/packages/billing',
};
