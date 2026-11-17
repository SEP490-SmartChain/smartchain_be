export { QrPutawayService } from './qr-putaway.service';
export {
  QrPutawayController,
  C06_ROUTES,
  type QrPutawayRoute,
} from './qr-putaway.controller';

import { QrPutawayController } from './qr-putaway.controller';
import { QrPutawayService } from './qr-putaway.service';

export const C06_CONTROLLERS = [QrPutawayController];
export const C06_PROVIDERS = [QrPutawayService];
