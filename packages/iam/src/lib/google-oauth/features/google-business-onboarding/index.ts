export { GoogleBusinessOnboardingService } from './google-business-onboarding.service';
export {
  GoogleBusinessOnboardingController,
  type RegisterGoogleBusinessClientResponse,
} from './google-business-onboarding.controller';
export * from './google-auth-response';
export {
  verifyGoogleAuthOrigin,
  type GoogleAuthRequestPort,
} from './google-auth-origin';
export * from './session-minter';

import { GoogleBusinessOnboardingController } from './google-business-onboarding.controller';
import { GoogleBusinessOnboardingService } from './google-business-onboarding.service';

export const C05_CONTROLLERS = [GoogleBusinessOnboardingController];
export const C05_PROVIDERS = [GoogleBusinessOnboardingService];
