const nxPreset = require('@nx/jest/preset').default;

module.exports = {
  ...nxPreset,
  transformIgnorePatterns: [
    'node_modules/(?!.*(@nestjs/bullmq|@nestjs/bull-shared))',
  ],
};
