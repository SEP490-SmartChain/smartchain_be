import { workerEnvironmentSchema } from './environment.schema';

describe('workerEnvironmentSchema', () => {
  it('rejects a missing encryption key in production', () => {
    expect(
      workerEnvironmentSchema.validate({ NODE_ENV: 'production' }).error,
    ).toBeDefined();
  });

  it.each(['invalid', 'ab'.repeat(31)])(
    'rejects a malformed encryption key %s',
    (key) => {
      expect(
        workerEnvironmentSchema.validate({
          NODE_ENV: 'development',
          CREDENTIAL_ENCRYPTION_KEY: key,
        }).error,
      ).toBeDefined();
    },
  );

  it('accepts a missing key in local development', () => {
    expect(
      workerEnvironmentSchema.validate({ NODE_ENV: 'development' }).error,
    ).toBeUndefined();
  });

  it('accepts an explicit valid key in production', () => {
    expect(
      workerEnvironmentSchema.validate({
        NODE_ENV: 'production',
        CREDENTIAL_ENCRYPTION_KEY: 'ab'.repeat(32),
      }).error,
    ).toBeUndefined();
  });
});
