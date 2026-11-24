import { OpsEventMapperService } from './ops-event-mapper.service';

export {
  OPS_EVENT_TOPICS,
  OPS_SYNC_AREAS,
  type OpsEventTopic,
} from './ops-event-catalog';
export { OpsEventMapperService } from './ops-event-mapper.service';

export const C05_PROVIDERS = [OpsEventMapperService] as const;
