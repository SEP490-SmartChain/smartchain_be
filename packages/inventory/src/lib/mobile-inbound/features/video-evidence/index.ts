export { VideoEvidenceService } from './video-evidence.service';
export {
  VideoEvidenceController,
  C04_ROUTES,
  type VideoEvidenceRoute,
} from './video-evidence.controller';
export type { MobileVideoEvidenceSummaryDto } from './video-evidence.service';

import { VideoEvidenceController } from './video-evidence.controller';
import { VideoEvidenceService } from './video-evidence.service';

export const C04_CONTROLLERS = [VideoEvidenceController];
export const C04_PROVIDERS = [VideoEvidenceService];
