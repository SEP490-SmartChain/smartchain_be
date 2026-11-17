export { GoogleTokenAuthService } from './google-token-auth.service';
export { GoogleTokenAuthController } from './google-token-auth.controller';

import { GoogleTokenAuthController } from './google-token-auth.controller';
import { GoogleTokenAuthService } from './google-token-auth.service';

export const C03_CONTROLLERS = [GoogleTokenAuthController];
export const C03_PROVIDERS = [GoogleTokenAuthService];
