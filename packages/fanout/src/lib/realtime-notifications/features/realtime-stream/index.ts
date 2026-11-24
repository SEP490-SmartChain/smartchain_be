import { RealtimeStreamController } from './realtime-stream.controller';
import { RealtimeStreamService } from './realtime-stream.service';

export {
  RealtimeStreamService,
  type OpenStreamOptions,
  type SseConnectedData,
  type SseHeartbeatData,
  type SseNotificationData,
  type SseUiSyncData,
} from './realtime-stream.service';
export { RealtimeStreamController } from './realtime-stream.controller';

export const C04_CONTROLLERS = [RealtimeStreamController] as const;
export const C04_PROVIDERS = [RealtimeStreamService] as const;
