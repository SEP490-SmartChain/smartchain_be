import { Test } from '@nestjs/testing';

import {
  CONTENT_PERSISTENCE_TOKEN,
  InMemoryContentPersistence,
  MOBILE_CLOCK_TOKEN,
  type ContentPersistence,
  type MobileClockPort,
} from '../../src/lib/mobile-inbound/shared';
import { MobileInboundModule } from '../../src/lib/mobile-inbound/mobile-inbound.module';
import {
  AsnLookupController,
  AsnLookupService,
} from '../../src/lib/mobile-inbound/features/asn-lookup';
import {
  VideoEvidenceController,
  VideoEvidenceService,
} from '../../src/lib/mobile-inbound/features/video-evidence';
import {
  CountDiscrepancyController,
  CountDiscrepancyService,
} from '../../src/lib/mobile-inbound/features/count-discrepancy';
import {
  QrPutawayController,
  QrPutawayService,
} from '../../src/lib/mobile-inbound/features/qr-putaway';
import {
  MOBILE_INBOUND_REPOSITORY,
  ContentPersistenceMobileInboundRepository,
} from '../../src/lib/mobile-inbound/runtime/mobile-inbound.repository';
import {
  SELLER_NOTIFICATION_TRANSPORT,
  SellerNotificationWorker,
  type SellerNotificationTransport,
} from '../../src/lib/mobile-inbound/runtime/seller-notification.worker';

class InMemoryRepositoryForTest extends ContentPersistenceMobileInboundRepository {
  constructor() {
    super(new InMemoryContentPersistence());
  }
}

describe('MobileInboundModule.forRoot', () => {
  it('wires all C03–C06 controllers, services and the shared persistence token', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MobileInboundModule.forRoot({
          persistence: InMemoryContentPersistence,
        }),
      ],
    }).compile();

    expect(moduleRef.get(AsnLookupService)).toBeInstanceOf(AsnLookupService);
    expect(moduleRef.get(VideoEvidenceService)).toBeInstanceOf(
      VideoEvidenceService,
    );
    expect(moduleRef.get(CountDiscrepancyService)).toBeInstanceOf(
      CountDiscrepancyService,
    );
    expect(moduleRef.get(QrPutawayService)).toBeInstanceOf(QrPutawayService);
    expect(moduleRef.get(AsnLookupController)).toBeInstanceOf(
      AsnLookupController,
    );
    expect(moduleRef.get(VideoEvidenceController)).toBeInstanceOf(
      VideoEvidenceController,
    );
    expect(moduleRef.get(CountDiscrepancyController)).toBeInstanceOf(
      CountDiscrepancyController,
    );
    expect(moduleRef.get(QrPutawayController)).toBeInstanceOf(
      QrPutawayController,
    );

    const persistence = moduleRef.get<ContentPersistence>(
      CONTENT_PERSISTENCE_TOKEN,
    );
    expect(persistence).toBeInstanceOf(InMemoryContentPersistence);

    const clock = moduleRef.get<MobileClockPort>(MOBILE_CLOCK_TOKEN);
    expect(clock.nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    await moduleRef.close();
  });

  it('registers the seller notification worker only when a transport is supplied', async () => {
    const transport: SellerNotificationTransport = {
      async send(): Promise<void> {
        return undefined;
      },
    };
    const moduleRef = await Test.createTestingModule({
      imports: [
        MobileInboundModule.forRoot({
          persistence: InMemoryContentPersistence,
          sellerNotificationTransport: {
            provide: SELLER_NOTIFICATION_TRANSPORT,
            useValue: transport,
          },
        }),
      ],
    }).compile();

    expect(moduleRef.get(SellerNotificationWorker)).toBeInstanceOf(
      SellerNotificationWorker,
    );
    await moduleRef.close();
  });

  it('wires the repository-shaped adapter when production Prisma is supplied', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MobileInboundModule.forRoot({
          repository: InMemoryRepositoryForTest,
          imports: [],
        }),
      ],
    }).compile();

    const repository = moduleRef.get<ContentPersistenceMobileInboundRepository>(
      MOBILE_INBOUND_REPOSITORY,
    );
    expect(repository).toBeInstanceOf(InMemoryRepositoryForTest);
    expect(moduleRef.get(AsnLookupService)).toBeInstanceOf(AsnLookupService);
    await moduleRef.close();
  });
});
