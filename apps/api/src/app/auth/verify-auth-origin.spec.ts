import 'reflect-metadata';
import type { Request } from 'express';

import {
  verifyAuthOrigin,
  verifyAuthOriginForRead,
} from './verify-auth-origin';

describe('verifyAuthOrigin', () => {
  const allowedOrigin = 'http://localhost:2324';

  function mockRequest(options: {
    isJson?: boolean;
    origin?: string;
  }): Request {
    return {
      headers: {
        ...(options.origin !== undefined ? { origin: options.origin } : {}),
      },
      is: (type: string) =>
        (options.isJson ?? true) && type === 'application/json',
    } as unknown as Request;
  }

  it('allows request when content-type is JSON and origin matches configuredOrigin', () => {
    const req = mockRequest({ isJson: true, origin: allowedOrigin });
    expect(() => verifyAuthOrigin(req, allowedOrigin)).not.toThrow();
  });

  it('allows request when content-type is JSON and origin is absent', () => {
    const req = mockRequest({ isJson: true });
    expect(() => verifyAuthOrigin(req, allowedOrigin)).not.toThrow();
  });

  it('rejects with AUTH.FORBIDDEN when content-type is not JSON', () => {
    const req = mockRequest({ isJson: false, origin: allowedOrigin });
    expect(() => verifyAuthOrigin(req, allowedOrigin)).toThrow(
      expect.objectContaining({
        code: 'AUTH.FORBIDDEN',
        messageKey: 'common.forbidden',
      }),
    );
  });

  it('rejects with AUTH.FORBIDDEN when origin does not match configuredOrigin', () => {
    const req = mockRequest({ isJson: true, origin: 'https://evil.com' });
    expect(() => verifyAuthOrigin(req, allowedOrigin)).toThrow(
      expect.objectContaining({
        code: 'AUTH.FORBIDDEN',
        messageKey: 'common.forbidden',
      }),
    );
  });
});

describe('verifyAuthOriginForRead', () => {
  const allowedOrigin = 'http://localhost:2324';

  function mockRequest(options: { origin?: string }): Request {
    return {
      headers: {
        ...(options.origin !== undefined ? { origin: options.origin } : {}),
      },
    } as unknown as Request;
  }

  it('allows a bodyless GET when origin is absent', () => {
    const req = mockRequest({});
    expect(() => verifyAuthOriginForRead(req, allowedOrigin)).not.toThrow();
  });

  it('allows a bodyless GET when origin matches configuredOrigin', () => {
    const req = mockRequest({ origin: allowedOrigin });
    expect(() => verifyAuthOriginForRead(req, allowedOrigin)).not.toThrow();
  });

  it('rejects with AUTH.FORBIDDEN when origin does not match configuredOrigin', () => {
    const req = mockRequest({ origin: 'https://evil.com' });
    expect(() => verifyAuthOriginForRead(req, allowedOrigin)).toThrow(
      expect.objectContaining({
        code: 'AUTH.FORBIDDEN',
        messageKey: 'common.forbidden',
      }),
    );
  });
});
