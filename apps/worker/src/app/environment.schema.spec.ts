import { workerEnvironmentSchema } from './environment.schema';

const storageConfig = {
  S3_ACCESS_KEY: 'synthetic-key',
  S3_SECRET_KEY: 'synthetic-secret',
};

describe('workerEnvironmentSchema', () => {
  it('rejects a missing encryption key in production', () => {
    expect(
      workerEnvironmentSchema.validate({
        NODE_ENV: 'production',
        ...storageConfig,
      }).error,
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

  it('accepts an explicit encryption key and private storage credentials in production', () => {
    expect(
      workerEnvironmentSchema.validate({
        NODE_ENV: 'production',
        ...storageConfig,
        CREDENTIAL_ENCRYPTION_KEY: 'ab'.repeat(32),
      }).error,
    ).toBeUndefined();
  });
  it.each(['S3_ACCESS_KEY', 'S3_SECRET_KEY'])(
    'rejects missing private artifact credential %s in production',
    (field) => {
      const configured = {
        NODE_ENV: 'production',
        ...storageConfig,
        CREDENTIAL_ENCRYPTION_KEY: 'ab'.repeat(32),
        [field]: undefined,
      };
      const { error } = workerEnvironmentSchema.validate(configured);
      expect(error?.details.map((detail) => detail.path.join('.'))).toContain(
        field,
      );
    },
  );
});
