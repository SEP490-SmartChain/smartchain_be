export * from './notification-center.dto';
export { NotificationCenterService } from './notification-center.service';
export {
  NotificationCenterController,
  parseListQuery,
  toRealtimePrincipal,
} from './notification-center.controller';

import { NotificationCenterController } from './notification-center.controller';
import { NotificationCenterService } from './notification-center.service';

export const C03_CONTROLLERS = [NotificationCenterController] as const;
export const C03_PROVIDERS = [NotificationCenterService] as const;
