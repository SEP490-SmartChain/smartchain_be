import type { ConfigService } from '@nestjs/config';
import pino from 'pino';

import { createLoggerParams } from './logger.config';
import { getRequestPath } from '../common/http/request-context';

describe('createLoggerParams', () => {
  it('removes carrier query credentials from logs and response metadata and redacts carrier headers', () => {
    const options = createLoggerParams({
      get: () => 'test',
    } as unknown as ConfigService).pinoHttp as pino.LoggerOptions;
    let output = '';
    const logger = pino(
      {
        level: 'info',
        redact: options.redact,
        serializers: options.serializers,
      },
      {
        write: (value: string) => {
          output += value;
        },
      },
    );
    const url = '/api/v1/webhooks/carriers/GHTK?hash=synthetic-query-secret';
    logger.info({
      req: {
        url,
        headers: { 'x-orca-webhook-token': 'synthetic-header-secret' },
      },
    });
    expect(output).not.toContain('synthetic-query-secret');
    expect(output).not.toContain('synthetic-header-secret');
    expect(output).toContain('/api/v1/webhooks/carriers/GHTK');
    expect(getRequestPath({ method: 'POST', url, headers: {} })).toBe(
      '/api/v1/webhooks/carriers/GHTK',
    );
  });
  const mockConfig = {
    get: jest.fn((key: string, defaultVal?: unknown) => {
      if (key === 'NODE_ENV') return 'test';
      if (key === 'LOG_LEVEL') return 'info';
      return defaultVal;
    }),
  } as unknown as ConfigService;

  it('redacts sensitive fields in Pino serialization', () => {
    const params = createLoggerParams(mockConfig);
    const pinoHttpOptions = params.pinoHttp as pino.LoggerOptions;

    let output = '';
    const destination = {
      write: (str: string) => {
        output += str;
      },
    };

    const logger = pino(
      {
        level: 'info',
        redact: pinoHttpOptions.redact,
      },
      destination,
    );

    const testPayload = {
      req: {
        headers: {
          authorization: 'Bearer super-secret-jwt',
          cookie: 'session_id=123456',
        },
        body: {
          email: 'user@example.com',
          resetToken: 'secret-token-value',
          resetUrl: 'https://example.com/reset#token=xyz',
          otp: '123456',
          password: 'secretPassword123!',
          otherField: 'safe-value',
        },
      },
      res: {
        headers: {
          'set-cookie': 'session=abc',
        },
      },
    };

    logger.info(testPayload, 'Test logging');

    const parsed = JSON.parse(output);
    expect(parsed.req.headers.authorization).toBe('[REDACTED]');
    expect(parsed.req.headers.cookie).toBe('[REDACTED]');
    expect(parsed.req.body.email).toBe('[REDACTED]');
    expect(parsed.req.body.resetToken).toBe('[REDACTED]');
    expect(parsed.req.body.resetUrl).toBe('[REDACTED]');
    expect(parsed.req.body.otp).toBe('[REDACTED]');
    expect(parsed.req.body.password).toBe('[REDACTED]');
    expect(parsed.req.body.otherField).toBe('safe-value');
    expect(parsed.res.headers['set-cookie']).toBe('[REDACTED]');
  });

  it('redacts the machine-to-machine X-Api-Key header of integrations', () => {
    const params = createLoggerParams(mockConfig);
    const pinoHttpOptions = params.pinoHttp as pino.LoggerOptions;
    let output = '';
    const logger = pino(
      { level: 'info', redact: pinoHttpOptions.redact },
      {
        write: (str: string) => {
          output += str;
        },
      },
    );

    logger.info(
      {
        req: {
          headers: {
            'x-api-key': `sck_0123456789abcdef_${'S'.repeat(43)}`,
            'content-type': 'application/json',
          },
        },
      },
      'ERP request',
    );

    const parsed = JSON.parse(output);
    expect(parsed.req.headers['x-api-key']).toBe('[REDACTED]');
    expect(parsed.req.headers['content-type']).toBe('application/json');
    expect(output).not.toContain('SSSSSSSSSS');
  });

  it('genReqId validates and preserves valid incoming x-request-id', () => {
    const params = createLoggerParams(mockConfig);
    const genReqId = (
      params.pinoHttp as unknown as {
        genReqId: (
          req: { headers: Record<string, string> },
          res: { setHeader: jest.Mock },
        ) => string;
      }
    ).genReqId;

    const setHeader = jest.fn();
    const validId = 'custom-request-id-123';
    const result = genReqId(
      { headers: { 'x-request-id': validId } },
      { setHeader },
    );

    expect(result).toBe(validId);
    expect(setHeader).toHaveBeenCalledWith('x-request-id', validId);
  });

  it('genReqId generates new UUID when incoming x-request-id contains CRLF or is invalid', () => {
    const params = createLoggerParams(mockConfig);
    const genReqId = (
      params.pinoHttp as unknown as {
        genReqId: (
          req: { headers: Record<string, string> },
          res: { setHeader: jest.Mock },
        ) => string;
      }
    ).genReqId;

    const setHeader = jest.fn();
    const maliciousId = 'malicious-id\r\nX-Injected: true';
    const result = genReqId(
      { headers: { 'x-request-id': maliciousId } },
      { setHeader },
    );

    expect(result).not.toBe(maliciousId);
    expect(result).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(setHeader).toHaveBeenCalledWith('x-request-id', result);
  });
});
