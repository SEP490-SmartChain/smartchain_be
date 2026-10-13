const nxPreset = require('@nx/jest/preset').default;

module.exports = {
  ...nxPreset,
  ...(process.env.ORCA_LOW_MEMORY === '1'
    ? { maxWorkers: 1, workerIdleMemoryLimit: '512MB' }
    : {}),
  transformIgnorePatterns: [
    'node_modules/(?!.*(@nestjs/bullmq|@nestjs/bull-shared))',
  ],
};
