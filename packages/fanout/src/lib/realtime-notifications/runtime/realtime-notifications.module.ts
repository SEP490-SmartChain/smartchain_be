import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { DbModule } from '@orca/db';
import { REALTIME_EVENT_BUS_PORT, RealtimeEventBusPort } from '@orca/shared';

import { C03_PROVIDERS } from '../features/notification-center';
import { C04_PROVIDERS } from '../features/realtime-stream';
import {
  C05_PROVIDERS,
  OpsEventMapperService,
} from '../features/ops-event-mapper';
import {
  C06_PROVIDERS,
  CommercialEventMapperService,
} from '../features/commercial-event-mapper';
import {
  REALTIME_CLOCK_TOKEN,
  REALTIME_EVENT_MAPPERS_TOKEN,
  REALTIME_PERSISTENCE_TOKEN,
  type RealtimeClockPort,
} from '../shared';
import { OutboxRealtimeRelayService } from './outbox-realtime-relay.service';
import { PrismaRealtimeNotificationPersistence } from './prisma-realtime-notification.persistence';
import { RealtimeRlsContextInterceptor } from './realtime-rls-context.interceptor';
import { RedisRealtimeEventBusAdapter } from './redis-realtime-event-bus.adapter';

const SYSTEM_CLOCK: RealtimeClockPort = {
  now: () => new Date(),
  nowIso: () => new Date().toISOString(),
};

@Global()
@Module({
  imports: [ConfigModule, DbModule],
  providers: [
    PrismaRealtimeNotificationPersistence,
    {
      provide: REALTIME_PERSISTENCE_TOKEN,
      useExisting: PrismaRealtimeNotificationPersistence,
    },
    {
      provide: REALTIME_CLOCK_TOKEN,
      useValue: SYSTEM_CLOCK,
    },
    ...C05_PROVIDERS,
    ...C06_PROVIDERS,
    {
      provide: REALTIME_EVENT_MAPPERS_TOKEN,
      inject: [OpsEventMapperService, CommercialEventMapperService],
      useFactory: (
        ops: OpsEventMapperService,
        commercial: CommercialEventMapperService,
      ) => [ops, commercial] as const,
    },
    RedisRealtimeEventBusAdapter,
    {
      provide: RealtimeEventBusPort,
      useExisting: RedisRealtimeEventBusAdapter,
    },
    {
      provide: REALTIME_EVENT_BUS_PORT,
      useExisting: RedisRealtimeEventBusAdapter,
    },
    ...C03_PROVIDERS,
    ...C04_PROVIDERS,
    RealtimeRlsContextInterceptor,
    {
      provide: APP_INTERCEPTOR,
      useClass: RealtimeRlsContextInterceptor,
    },
  ],
  exports: [
    PrismaRealtimeNotificationPersistence,
    REALTIME_PERSISTENCE_TOKEN,
    REALTIME_CLOCK_TOKEN,
    REALTIME_EVENT_MAPPERS_TOKEN,
    RealtimeEventBusPort,
    REALTIME_EVENT_BUS_PORT,
    ...C03_PROVIDERS,
    ...C04_PROVIDERS,
    ...C05_PROVIDERS,
    ...C06_PROVIDERS,
  ],
})
export class RealtimeNotificationsModule {}

@Global()
@Module({
  imports: [ConfigModule, DbModule],
  providers: [
    PrismaRealtimeNotificationPersistence,
    {
      provide: REALTIME_PERSISTENCE_TOKEN,
      useExisting: PrismaRealtimeNotificationPersistence,
    },
    {
      provide: REALTIME_CLOCK_TOKEN,
      useValue: SYSTEM_CLOCK,
    },
    ...C05_PROVIDERS,
    ...C06_PROVIDERS,
    {
      provide: REALTIME_EVENT_MAPPERS_TOKEN,
      inject: [OpsEventMapperService, CommercialEventMapperService],
      useFactory: (
        ops: OpsEventMapperService,
        commercial: CommercialEventMapperService,
      ) => [ops, commercial] as const,
    },
    RedisRealtimeEventBusAdapter,
    {
      provide: RealtimeEventBusPort,
      useExisting: RedisRealtimeEventBusAdapter,
    },
    {
      provide: REALTIME_EVENT_BUS_PORT,
      useExisting: RedisRealtimeEventBusAdapter,
    },
    OutboxRealtimeRelayService,
  ],
  exports: [
    PrismaRealtimeNotificationPersistence,
    REALTIME_PERSISTENCE_TOKEN,
    REALTIME_CLOCK_TOKEN,
    RealtimeEventBusPort,
    REALTIME_EVENT_BUS_PORT,
    ...C05_PROVIDERS,
    ...C06_PROVIDERS,
    OutboxRealtimeRelayService,
  ],
})
export class RealtimeNotificationsWorkerModule {}
