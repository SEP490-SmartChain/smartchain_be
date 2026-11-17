import {
  Module,
  type DynamicModule,
  type Provider,
  type Type,
} from '@nestjs/common';

import { DbModule } from '@orca/db';

import {
  CONTENT_PERSISTENCE_TOKEN,
  MOBILE_CLOCK_TOKEN,
  type ContentPersistence,
} from './shared';
import { C03_CONTROLLERS, C03_PROVIDERS } from './features/asn-lookup';
import { C04_CONTROLLERS, C04_PROVIDERS } from './features/video-evidence';
import { C05_CONTROLLERS, C05_PROVIDERS } from './features/count-discrepancy';
import { C06_CONTROLLERS, C06_PROVIDERS } from './features/qr-putaway';
import { SystemMobileClock } from './runtime/system-mobile-clock';
import { SellerNotificationWorker } from './runtime/seller-notification.worker';
import {
  MOBILE_INBOUND_REPOSITORY,
  type MobileInboundRepository,
} from './runtime/mobile-inbound.repository';

export interface MobileInboundModuleOptions {
  /**
   * Wave 1 in-memory persistence. Use only for tests/local demos; production
   * supplies the repository-shaped Prisma adapter below.
   */
  readonly persistence?: Type<ContentPersistence>;
  /** Repository-shaped production persistence (Prisma). */
  readonly repository?: Type<MobileInboundRepository>;
  /** Optional seller-delivery adapter (email/webhook/push). */
  readonly sellerNotificationTransport?: Provider;
  /** Extra imports required by the repository adapter (defaults to DbModule). */
  readonly imports?: readonly Type<unknown>[];
}

/**
 * C12 module boundary for the mobile-inbound slice.
 *
 * The module deliberately owns no HTTP transport: route/auth mapping lives in
 * the `api` composition root, which may depend on both `@orca/iam` and
 * `@orca/inventory` without violating Nx scope constraints.
 */
@Module({})
export class MobileInboundModule {
  static forRoot(options: MobileInboundModuleOptions): DynamicModule {
    if (!options.persistence && !options.repository) {
      throw new Error(
        'MobileInboundModule.forRoot requires persistence or repository.',
      );
    }

    const providers: Provider[] = [
      { provide: MOBILE_CLOCK_TOKEN, useClass: SystemMobileClock },
      ...C03_PROVIDERS,
      ...C04_PROVIDERS,
      ...C05_PROVIDERS,
      ...C06_PROVIDERS,
      ...C03_CONTROLLERS,
      ...C04_CONTROLLERS,
      ...C05_CONTROLLERS,
      ...C06_CONTROLLERS,
    ];
    if (options.persistence) {
      providers.push({
        provide: CONTENT_PERSISTENCE_TOKEN,
        useClass: options.persistence,
      });
    }
    if (options.repository) {
      providers.push({
        provide: MOBILE_INBOUND_REPOSITORY,
        useClass: options.repository,
      });
    }

    const exports: NonNullable<DynamicModule['exports']> = [
      ...(options.persistence ? [CONTENT_PERSISTENCE_TOKEN] : []),
      ...(options.repository ? [MOBILE_INBOUND_REPOSITORY] : []),
      ...C03_PROVIDERS,
      ...C04_PROVIDERS,
      ...C05_PROVIDERS,
      ...C06_PROVIDERS,
      ...C03_CONTROLLERS,
      ...C04_CONTROLLERS,
      ...C05_CONTROLLERS,
      ...C06_CONTROLLERS,
    ];

    if (options.sellerNotificationTransport) {
      providers.push(
        options.sellerNotificationTransport,
        SellerNotificationWorker,
      );
      exports.push(SellerNotificationWorker);
    }

    return {
      module: MobileInboundModule,
      imports: [...(options.imports ?? (options.repository ? [DbModule] : []))],
      providers,
      exports,
    };
  }
}
