export { AsnLookupService } from './asn-lookup.service';
export {
  AsnLookupController,
  C03_ROUTES,
  type AsnLookupRoute,
} from './asn-lookup.controller';

import { AsnLookupController } from './asn-lookup.controller';
import { AsnLookupService } from './asn-lookup.service';

export const C03_CONTROLLERS = [AsnLookupController];
export const C03_PROVIDERS = [AsnLookupService];
