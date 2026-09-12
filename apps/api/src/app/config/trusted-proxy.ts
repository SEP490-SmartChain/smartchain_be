import type { INestApplication } from '@nestjs/common';
import type { Express } from 'express';

export interface TrustedProxyConfigReader {
  get(key: string, defaultValue?: unknown): unknown;
}

export function configureTrustedProxy(
  target: Express | INestApplication,
  config: TrustedProxyConfigReader,
): void {
  const hops = Number(config.get('TRUST_PROXY_HOPS', 0) ?? 0);

  const expressApp: Express =
    typeof (target as INestApplication).getHttpAdapter === 'function'
      ? ((target as INestApplication).getHttpAdapter().getInstance() as Express)
      : (target as Express);

  if (hops === 0) {
    expressApp.set('trust proxy', false);
  } else if (hops === 1) {
    expressApp.set('trust proxy', 1);
  } else {
    throw new Error(
      `Invalid TRUST_PROXY_HOPS: ${hops}. Only 0 or 1 is supported.`,
    );
  }
}
