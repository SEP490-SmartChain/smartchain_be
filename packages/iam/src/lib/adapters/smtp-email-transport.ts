import * as net from 'node:net';
import * as tls from 'node:tls';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

import { ApplicationError } from '@smartchain/shared';

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly from: string;
  readonly user?: string;
  readonly pass?: string;
  readonly secure: boolean;
  readonly requireTls: boolean;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
  messageId?: string;
  headers?: Record<string, string>;
}

export interface SmtpLikeError {
  code?: string;
  responseCode?: number;
  message?: string;
}

export function isSmtpLikeError(error: unknown): error is SmtpLikeError {
  return typeof error === 'object' && error !== null;
}

export function isRetryableSmtpError(error: unknown): boolean {
  if (!isSmtpLikeError(error)) return false;

  const responseCode =
    typeof error.responseCode === 'number' ? error.responseCode : undefined;
  if (responseCode !== undefined) {
    if (responseCode >= 400 && responseCode < 500) {
      return true;
    }
    if (responseCode >= 500 && responseCode < 600) {
      return false;
    }
  }

  const code = typeof error.code === 'string' ? error.code.toUpperCase() : '';
  const transientCodes = new Set([
    'ETIMEDOUT',
    'ECONNREFUSED',
    'ECONNRESET',
    'ESOCKET',
    'EAI_AGAIN',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'EPIPE',
    'ETIMED',
    'EDNS',
    'SMTP_TIMEOUT',
    'EMAIL.TIMEOUT',
  ]);

  if (transientCodes.has(code)) {
    return true;
  }

  const permanentCodes = new Set(['EAUTH', 'EENVELOPE']);
  if (permanentCodes.has(code)) {
    return false;
  }

  return false;
}

export function parseBoolean(
  value: unknown,
  defaultValue: boolean,
  varName = 'boolean variable',
): boolean {
  if (value === undefined || value === null) {
    return defaultValue;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1') return true;
    if (trimmed === 'false' || trimmed === '0') return false;
  }
  throw new Error(
    `Invalid boolean value for ${varName}. Expected true/false or 1/0.`,
  );
}

export function validateSmtpConfig(configService: ConfigService): SmtpConfig {
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');
  const isProdOrStaging = nodeEnv === 'production' || nodeEnv === 'staging';

  const rawHost = configService.get<string>('SMTP_HOST', '127.0.0.1').trim();
  const host = rawHost === 'localhost' ? '127.0.0.1' : rawHost;
  if (!host) {
    throw new Error('SMTP_HOST is required.');
  }

  const rawPort = configService.get<number | string>('SMTP_PORT', 1025);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.');
  }

  const from = configService
    .get<string>('SMTP_FROM', 'no-reply@smartchain.local')
    .trim();
  if (!from || /[\r\n]/.test(from)) {
    throw new Error(
      'SMTP_FROM must be a valid email without CR/LF characters.',
    );
  }

  const user = configService.get<string>('SMTP_USER');
  const pass = configService.get<string>('SMTP_PASSWORD');
  const hasUser = Boolean(user && user.trim());
  const hasPass = Boolean(pass && pass.trim());
  if ((hasUser && !hasPass) || (!hasUser && hasPass)) {
    throw new Error(
      'SMTP_USER and SMTP_PASSWORD must either both be provided or both be omitted.',
    );
  }

  const secure = parseBoolean(
    configService.get('SMTP_SECURE'),
    false,
    'SMTP_SECURE',
  );
  const defaultRequireTls = isProdOrStaging;
  const requireTls = parseBoolean(
    configService.get('SMTP_REQUIRE_TLS'),
    defaultRequireTls,
    'SMTP_REQUIRE_TLS',
  );

  if (isProdOrStaging && !requireTls && !secure) {
    throw new Error(
      'SMTP must use secure or requireTLS in production and staging environments.',
    );
  }

  return {
    host,
    port,
    from,
    user: hasUser && user ? user.trim() : undefined,
    pass: hasPass && pass ? pass : undefined,
    secure,
    requireTls,
  };
}

@Injectable()
export class SmtpEmailTransport {
  readonly config: SmtpConfig;
  private testCa?: string | Buffer;

  constructor(configService: ConfigService) {
    this.config = validateSmtpConfig(configService);
  }

  /** Internal test seam for integration testing with custom TLS CA fixtures */
  setTestCa(ca: string | Buffer | undefined): void {
    this.testCa = ca;
  }

  async sendMail(options: SendMailOptions, timeoutMs = 30000): Promise<void> {
    let timer: NodeJS.Timeout | null = null;
    let ownedSocket: net.Socket | null = null;
    let aborted = false;
    let settled = false;

    const transporter = nodemailer.createTransport({
      host: this.config.host,
      port: this.config.port,
      secure: this.config.secure,
      requireTLS: this.config.requireTls,
      auth:
        this.config.user && this.config.pass
          ? { user: this.config.user, pass: this.config.pass }
          : undefined,
      tls: {
        rejectUnauthorized: true,
        ...(this.testCa ? { ca: this.testCa } : {}),
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      getSocket: (
        opts: nodemailer.TransportOptions,
        callback: (
          err: Error | null,
          res?: { connection: net.Socket; secured?: boolean } | boolean,
        ) => void,
      ) => {
        if (aborted || settled) {
          callback(new Error('Send operation already timed out or aborted.'));
          return;
        }

        try {
          const socketHost =
            (opts as { host?: string }).host || this.config.host;
          const socketPort =
            (opts as { port?: number }).port || this.config.port;

          let sock: net.Socket;
          if (this.config.secure) {
            sock = tls.connect({
              host: socketHost,
              port: socketPort,
              servername: socketHost,
              rejectUnauthorized: true,
              ...(this.testCa ? { ca: this.testCa } : {}),
            });
          } else {
            sock = net.connect({
              host: socketHost,
              port: socketPort,
            });
          }

          ownedSocket = sock;

          if (aborted || settled) {
            sock.destroy();
            callback(new Error('Send operation already timed out or aborted.'));
            return;
          }

          let callbackFired = false;
          const onConnect = () => {
            if (callbackFired) return;
            callbackFired = true;
            if (aborted || settled) {
              sock.destroy();
              callback(
                new Error('Send operation already timed out or aborted.'),
              );
              return;
            }
            callback(null, {
              connection: sock,
              secured: this.config.secure,
            });
          };

          const onError = (err: Error) => {
            if (callbackFired) return;
            callbackFired = true;
            sock.destroy();
            callback(err);
          };

          sock.once(
            this.config.secure ? 'secureConnect' : 'connect',
            onConnect,
          );
          sock.once('error', onError);
        } catch (syncErr) {
          callback(syncErr as Error);
        }
      },
    } as nodemailer.TransportOptions);

    try {
      await new Promise<void>((resolve, reject) => {
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          fn();
        };

        timer = setTimeout(() => {
          settle(() => {
            aborted = true;
            if (ownedSocket) {
              try {
                ownedSocket.destroy();
              } catch {
                // ignore
              }
            }
            try {
              transporter.close();
            } catch {
              // ignore
            }
            reject(
              new ApplicationError({
                category: 'DEPENDENCY_UNAVAILABLE',
                code: 'EMAIL.TIMEOUT',
                message: `SMTP send operation timed out after ${timeoutMs / 1000} seconds.`,
                messageKey: 'auth.emailSendFailed',
                retryable: true,
              }),
            );
          });
        }, timeoutMs);

        try {
          transporter.sendMail(
            {
              from: this.config.from,
              to: options.to,
              subject: options.subject,
              html: options.html,
              text: options.text,
              messageId: options.messageId,
              headers: options.headers,
            },
            (err) => {
              settle(() => {
                try {
                  transporter.close();
                } catch {
                  // ignore
                }

                if (err) {
                  const isTimeout =
                    aborted ||
                    (isSmtpLikeError(err) &&
                      (err.code === 'ETIMEDOUT' ||
                        err.code === 'SMTP_TIMEOUT' ||
                        err.code === 'EMAIL.TIMEOUT'));

                  const code = isTimeout
                    ? 'EMAIL.TIMEOUT'
                    : 'EMAIL.SEND_FAILED';
                  const retryable = isTimeout
                    ? true
                    : isRetryableSmtpError(err);

                  reject(
                    new ApplicationError({
                      category: 'DEPENDENCY_UNAVAILABLE',
                      code,
                      message: isTimeout
                        ? `SMTP send operation timed out after ${timeoutMs / 1000} seconds.`
                        : 'Failed to send email via SMTP.',
                      messageKey: 'auth.emailSendFailed',
                      cause: err,
                      retryable,
                    }),
                  );
                } else {
                  resolve();
                }
              });
            },
          );
        } catch (syncErr) {
          settle(() => {
            aborted = true;
            if (ownedSocket) {
              try {
                ownedSocket.destroy();
              } catch {
                // ignore
              }
            }
            try {
              transporter.close();
            } catch {
              // ignore
            }
            reject(
              new ApplicationError({
                category: 'DEPENDENCY_UNAVAILABLE',
                code: 'EMAIL.SEND_FAILED',
                message: 'Failed to send email via SMTP.',
                messageKey: 'auth.emailSendFailed',
                cause: syncErr,
                retryable: false,
              }),
            );
          });
        }
      });
    } catch (outerErr) {
      if (outerErr instanceof ApplicationError) {
        throw outerErr;
      }
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'EMAIL.SEND_FAILED',
        message: 'Failed to send email via SMTP.',
        messageKey: 'auth.emailSendFailed',
        cause: outerErr,
        retryable: false,
      });
    } finally {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }
  }
}
