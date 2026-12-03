import { randomUUID } from 'node:crypto';

import type { ConfigService } from '@nestjs/config';
import type { Params } from 'nestjs-pino';

const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  // API key máy-với-máy của ERP/POS (`ApiKeyRoute`); header có dấu gạch nên dùng ngoặc.
  'req.headers["x-api-key"]',
  'req.headers["x-orca-webhook-token"]',
  'req.query.hash',
  'req.body.TOKEN',
  'req.body.DATA.TOKEN',
  'req.headers["x-signnow-signature"]',
  'req.body.meta.access_token',
  'req.body.signingUrl',
  'req.body.bankReference',
  'req.body.accountNumber',
  'req.body.accountHolder',
  'req.body.evidenceKey',
  'req.rawBody',
  'req.body.content',
  'req.body.password',
  'req.body.newPassword',
  'req.body.confirmPassword',
  'req.body.accessToken',
  'req.body.refreshToken',
  'req.body.token',
  'req.body.credentials',
  'req.body.email',
  'req.body.resetToken',
  'req.body.resetUrl',
  'req.body.otp',
  'res.headers.set-cookie',
] as const;

export function createLoggerParams(config: ConfigService): Params {
  const isDevelopment = config.get<string>('NODE_ENV') === 'development';

  return {
    pinoHttp: {
      level: config.get<string>('LOG_LEVEL', 'info'),
      redact: {
        paths: [...REDACTED_PATHS],
        censor: '[REDACTED]',
      },
      serializers: {
        req: (request: {
          id?: unknown;
          method?: unknown;
          url?: string;
          headers?: unknown;
          remoteAddress?: unknown;
          remotePort?: unknown;
        }) => ({
          id: request.id,
          method: request.method,
          // GHTK carries its credential in the callback query string.
          url: request.url?.includes('/webhooks/carriers/')
            ? request.url.split('?')[0]
            : request.url,
          headers: request.headers,
          remoteAddress: request.remoteAddress,
          remotePort: request.remotePort,
        }),
      },
      autoLogging: {
        ignore: (request) =>
          request.url === '/api/health' || request.url === '/health',
      },
      genReqId: (request, response) => {
        const incomingId = request.headers['x-request-id'];
        const isValidId =
          typeof incomingId === 'string' &&
          incomingId.length >= 1 &&
          incomingId.length <= 128 &&
          !/[\r\n]/.test(incomingId);
        const requestId = isValidId ? incomingId : randomUUID();
        response.setHeader('x-request-id', requestId);
        return requestId;
      },
      ...(isDevelopment
        ? {
            transport: {
              target: 'pino-pretty',
              options: {
                colorize: true,
                singleLine: true,
                translateTime: 'SYS:standard',
              },
            },
          }
        : {}),
    },
  };
}
