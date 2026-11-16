import jwt from 'jsonwebtoken';

import {
  GoogleOAuthDomainError,
  type GoogleOnboardingClaims,
  type GoogleOnboardingTokenPort,
} from '../shared';

const ONBOARDING_TTL_SECONDS = 900;
const ONBOARDING_ISSUER = 'orca';
const ONBOARDING_AUDIENCE = 'orca:google-onboarding';

export interface JwtGoogleOnboardingTokenOptions {
  readonly secret: string | (() => string);
  readonly nowSeconds?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function validateOnboardingSecret(secret: string): string {
  if (secret.trim().length < 16) {
    throw new Error(
      'GOOGLE_ONBOARDING_TOKEN_SECRET must be at least 16 characters.',
    );
  }
  return secret;
}

function invalidOnboardingToken(): GoogleOAuthDomainError {
  return new GoogleOAuthDomainError(
    401,
    'AUTH.ONBOARDING_TOKEN_EXPIRED',
    'Google onboarding session has expired or is invalid.',
    'auth.onboardingTokenExpired',
  );
}

/**
 * C11 — signed onboarding token (HS256, 15 minutes).
 *
 * The token only certifies what Google already verified (`sub`, `email`,
 * `fullName`, `avatarUrl`). It carries no password, session or tenant claim.
 */
export class JwtGoogleOnboardingTokenAdapter
  implements GoogleOnboardingTokenPort
{
  private readonly getSecret: () => string;
  private readonly nowSeconds: () => number;

  constructor(options: JwtGoogleOnboardingTokenOptions) {
    if (typeof options.secret === 'string') {
      const staticSecret = validateOnboardingSecret(options.secret);
      this.getSecret = () => staticSecret;
    } else {
      const resolveSecret = options.secret;
      this.getSecret = () => validateOnboardingSecret(resolveSecret());
    }
    this.nowSeconds =
      options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  issue(
    claims: Omit<GoogleOnboardingClaims, 'issuedAt' | 'expiresAt'>,
  ): string {
    const issuedAt = this.nowSeconds();
    return jwt.sign(
      {
        sub: claims.googleSub,
        email: claims.email,
        fullName: claims.fullName,
        avatarUrl: claims.avatarUrl,
        iat: issuedAt,
        exp: issuedAt + ONBOARDING_TTL_SECONDS,
      },
      this.getSecret(),
      {
        algorithm: 'HS256',
        issuer: ONBOARDING_ISSUER,
        audience: ONBOARDING_AUDIENCE,
      },
    );
  }

  verify(token: string): GoogleOnboardingClaims {
    if (typeof token !== 'string' || token.trim().length === 0) {
      throw invalidOnboardingToken();
    }
    let payload: unknown;
    try {
      payload = jwt.verify(token, this.getSecret(), {
        algorithms: ['HS256'],
        issuer: ONBOARDING_ISSUER,
        audience: ONBOARDING_AUDIENCE,
        clockTimestamp: this.nowSeconds(),
      });
    } catch {
      throw invalidOnboardingToken();
    }
    if (!isRecord(payload)) {
      throw invalidOnboardingToken();
    }
    const googleSub = payload['sub'];
    const email = payload['email'];
    const fullName = payload['fullName'];
    const avatarUrl = payload['avatarUrl'];
    const issuedAt = payload['iat'];
    const expiresAt = payload['exp'];
    if (
      typeof googleSub !== 'string' ||
      googleSub.trim().length === 0 ||
      typeof email !== 'string' ||
      !email.includes('@') ||
      typeof fullName !== 'string' ||
      typeof issuedAt !== 'number' ||
      typeof expiresAt !== 'number'
    ) {
      throw invalidOnboardingToken();
    }
    return {
      googleSub,
      email: email.trim().toLowerCase(),
      fullName: fullName.trim(),
      avatarUrl: typeof avatarUrl === 'string' ? avatarUrl : null,
      issuedAt,
      expiresAt,
    };
  }
}
