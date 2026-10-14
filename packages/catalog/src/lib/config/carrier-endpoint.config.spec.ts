import { configuredCarrierEnvironment } from './carrier-endpoint.config';

describe('configuredCarrierEnvironment', () => {
  it('defaults to SANDBOX when unset or blank', () => {
    expect(configuredCarrierEnvironment(undefined)).toBe('SANDBOX');
    expect(configuredCarrierEnvironment('  ')).toBe('SANDBOX');
  });
  it('accepts PRODUCTION only when the deployment sets it', () => {
    expect(configuredCarrierEnvironment('PRODUCTION')).toBe('PRODUCTION');
  });
  it.each(['STAGING', 'production', 'prod'])(
    'rejects %s instead of guessing',
    (v) => {
      expect(() => configuredCarrierEnvironment(v)).toThrow();
    },
  );
});
