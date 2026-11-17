export { GoogleSessionLoginService } from './google-session-login.service';
export {
  GOOGLE_REFRESH_COOKIE_NAME,
  GOOGLE_REFRESH_COOKIE_PATH,
  GoogleSessionLoginController,
  buildGoogleRefreshCookieOptions,
  type GoogleAuthResponsePort,
  type GoogleLoginClientResponse,
  type GoogleRefreshCookieOptions,
} from './google-session-login.controller';
export {
  verifyGoogleAuthOrigin,
  type GoogleAuthRequestPort,
} from './google-auth-origin';
export {
  C04_SESSION_MINTER,
  GOOGLE_REFRESH_TTL_MS,
  createOpaqueSessionMinter,
  type GoogleSessionMintInput,
  type GoogleSessionMinterPort,
  type GoogleSessionTokens,
} from './session-minter';

import { GoogleSessionLoginController } from './google-session-login.controller';
import { GoogleSessionLoginService } from './google-session-login.service';

export const C04_CONTROLLERS = [GoogleSessionLoginController];
export const C04_PROVIDERS = [GoogleSessionLoginService];
