import { Module } from '@nestjs/common';
import { DispatchModule } from '@orca/dispatch';
import { IamModule } from '@orca/iam';
import { UploadModule } from '@orca/uploads';

import { SellerFreightController } from './seller-freight.controller';
import { PackedDispatchReviewController } from './packed-dispatch-review.controller';
import { DispatchReviewController } from './dispatch-review.controller';

export const SELLER_FREIGHT_API_CONTROLLERS = [
  PackedDispatchReviewController,
  SellerFreightController,
  DispatchReviewController,
];

@Module({
  imports: [DispatchModule.register({ imports: [UploadModule] }), IamModule],
  controllers: SELLER_FREIGHT_API_CONTROLLERS,
})
export class SellerFreightApiModule {}
