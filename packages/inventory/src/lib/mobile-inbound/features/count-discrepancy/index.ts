export { CountDiscrepancyService } from './count-discrepancy.service';
export {
  CountDiscrepancyController,
  C05_ROUTES,
  type CountDiscrepancyRoute,
} from './count-discrepancy.controller';

import { CountDiscrepancyController } from './count-discrepancy.controller';
import { CountDiscrepancyService } from './count-discrepancy.service';

export const C05_CONTROLLERS = [CountDiscrepancyController];
export const C05_PROVIDERS = [CountDiscrepancyService];
