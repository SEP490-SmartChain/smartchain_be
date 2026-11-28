import { Module } from '@nestjs/common';
import { DispatchModule } from '@orca/dispatch';
import { IamModule } from '@orca/iam';
import { UploadModule } from '@orca/uploads';

import { SellerFreightController } from './seller-freight.controller';

export const SELLER_FREIGHT_API_CONTROLLERS = [SellerFreightController];

@Module({
  imports: [DispatchModule.register({ imports: [UploadModule] }), IamModule],
  controllers: [SellerFreightController],
})
export class SellerFreightApiModule {}
