process.env['DATABASE_URL'] ??=
  'postgresql://orca:orca@127.0.0.1:5432/orca_test?schema=public';

import { Test } from '@nestjs/testing';

import { DbModule } from '@orca/db';

import { MOBILE_INBOUND_REPOSITORY } from '../../src/lib/mobile-inbound/runtime/mobile-inbound.repository';
import { PrismaMobileInboundRepository } from '../../src/lib/mobile-inbound/runtime/prisma-mobile-inbound.repository';
import { MobileInboundModule } from '../../src/lib/mobile-inbound/mobile-inbound.module';
import { AsnLookupService } from '../../src/lib/mobile-inbound/features/asn-lookup';

describe('MobileInboundModule Prisma composition', () => {
  it('resolves PrismaService and the repository without a persistence fallback', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        DbModule,
        MobileInboundModule.forRoot({
          repository: PrismaMobileInboundRepository,
        }),
      ],
    }).compile();

    expect(moduleRef.get(MOBILE_INBOUND_REPOSITORY)).toBeInstanceOf(
      PrismaMobileInboundRepository,
    );
    expect(moduleRef.get(AsnLookupService)).toBeInstanceOf(AsnLookupService);

    await moduleRef.close();
  });
});
