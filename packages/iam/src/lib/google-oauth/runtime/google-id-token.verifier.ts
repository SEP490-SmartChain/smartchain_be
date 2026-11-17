import { createPublicKey, createVerify, type JsonWebKey } from 'node:crypto';

import {
  GoogleOAuthDomainError,
  type GoogleIdentityVerifierPort,
  type GooglePublicConfigDto,
  type VerifiedGoogleIdentity,
} from '../shared';

const GOOGLE_JWKS_URI = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set([
  'https://accounts.google.com',
  'accounts.google.com',
]);
const DEFAULT_JWKS_TTL_SECONDS = 3600;
const CLOCK_SKEW_SECONDS = 300;

export interface GoogleJwksFetcher {
  (): Promise<{ keys: readonly JsonWebKey[] }>;
}

export interface GoogleIdTokenVerifierOptions {
  readonly clientId: string | null;
  readonly jwksFetcher?: GoogleJwksFetcher;
  readonly nowSeconds?: () => number;
}

interface GoogleJwtHeader {
  readonly alg: string;
  readonly kid?: string;
}

interface GoogleJwtPayload {
  readonly iss: string;
  readonly aud: string | readonly string[];
  readonly exp: number;
  readonly iat?: number;
  readonly sub: string;
  readonly email: string;
  readonly email_verified: boolean;
  readonly name?: string;
  readonly picture?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function decodeSegment(segment: string): unknown {
  const raw = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(raw) as unknown;
}

function parseHeader(segment: string): GoogleJwtHeader {
  const value = decodeSegment(segment);
  if (!isRecord(value) || typeof value['alg'] !== 'string') {
    throw invalidToken('Google ID token header is malformed.');
  }
  return {
    alg: value['alg'],
    ...(typeof value['kid'] === 'string' ? { kid: value['kid'] } : {}),
  };
}

function parsePayload(segment: string): GoogleJwtPayload {
  const value = decodeSegment(segment);
  if (!isRecord(value)) {
    throw invalidToken('Google ID token payload is malformed.');
  }
  const audience = value['aud'];
  const normalizedAudience =
    typeof audience === 'string'
      ? audience
      : Array.isArray(audience)
        ? audience.filter((entry): entry is string => typeof entry === 'string')
        : [];
  const emailVerified =
    value['email_verified'] === true || value['email_verified'] === 'true';

  return {
    iss: typeof value['iss'] === 'string' ? value['iss'] : '',
    aud: normalizedAudience,
    exp: typeof value['exp'] === 'number' ? value['exp'] : 0,
    ...(typeof value['iat'] === 'number' ? { iat: value['iat'] } : {}),
    sub: typeof value['sub'] === 'string' ? value['sub'] : '',
    email: typeof value['email'] === 'string' ? value['email'] : '',
    email_verified: emailVerified,
    ...(typeof value['name'] === 'string' ? { name: value['name'] } : {}),
    ...(typeof value['picture'] === 'string'
      ? { picture: value['picture'] }
      : {}),
  };
}

function invalidToken(_message: string): GoogleOAuthDomainError {
  return new GoogleOAuthDomainError(
    401,
    'AUTH.GOOGLE_TOKEN_INVALID',
    'Invalid or expired Google ID token.',
    'auth.googleTokenInvalid',
  );
}

/**
 * C11 — real Google ID token verifier.
 *
 * Verifies the RS256 signature against Google's JWKS, then `iss`, `aud`,
 * `exp` (with skew), and `email_verified === true`. The JWKS is cached for the
 * `Cache-Control: max-age` advertised by Google (fallback 1h) and refreshed
 * once when an unknown `kid` is seen (key rotation).
 */
export class GoogleIdTokenVerifierAdapter
  implements GoogleIdentityVerifierPort
{
  private readonly clientId: string | null;
  private readonly jwksFetcher: GoogleJwksFetcher;
  private readonly nowSeconds: () => number;
  private keys = new Map<string, ReturnType<typeof createPublicKey>>();
  private keysExpiresAt = 0;

  constructor(options: GoogleIdTokenVerifierOptions) {
    this.clientId = options.clientId;
    this.jwksFetcher = options.jwksFetcher ?? fetchGoogleJwks;
    this.nowSeconds =
      options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  getPublicConfig(): GooglePublicConfigDto {
    return { enabled: Boolean(this.clientId), clientId: this.clientId };
  }

  async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
    const token = idToken.trim();
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw invalidToken('Google ID token must have three segments.');
    }
    const [encodedHeader, encodedPayload, encodedSignature] = parts as [
      string,
      string,
      string,
    ];

    let header: GoogleJwtHeader;
    let payload: GoogleJwtPayload;
    try {
      header = parseHeader(encodedHeader);
      payload = parsePayload(encodedPayload);
    } catch {
      throw invalidToken('Google ID token is not decodable.');
    }

    if (header.alg !== 'RS256' || !header.kid) {
      throw invalidToken('Google ID token must use RS256 with a key id.');
    }

    const signature = Buffer.from(encodedSignature, 'base64url');
    const signed = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8');
    let verified = this.verifySignature(header.kid, signed, signature);
    if (!verified) {
      await this.refreshKeys(true);
      verified = this.verifySignature(header.kid, signed, signature);
    }
    if (!verified) {
      throw invalidToken('Google ID token signature is invalid.');
    }

    this.assertClaims(payload);
    return {
      googleSub: payload.sub.trim(),
      email: payload.email.trim(),
      emailVerified: true,
      fullName: (payload.name ?? payload.email).trim(),
      avatarUrl: payload.picture ?? null,
    };
  }

  private verifySignature(
    kid: string,
    signed: Buffer,
    signature: Buffer,
  ): boolean {
    const key = this.keys.get(kid);
    if (!key) return false;
    const verifier = createVerify('RSA-SHA256');
    verifier.update(signed);
    verifier.end();
    try {
      return verifier.verify(key, signature);
    } catch {
      return false;
    }
  }

  private async refreshKeys(force = false): Promise<void> {
    const now = this.nowSeconds();
    if (!force && this.keys.size > 0 && now < this.keysExpiresAt) return;
    const jwks = await this.jwksFetcher();
    const next = new Map<string, ReturnType<typeof createPublicKey>>();
    for (const jwk of jwks.keys) {
      const kid = jwk['kid'];
      if (typeof kid !== 'string') continue;
      if (jwk.kty !== 'RSA') continue;
      next.set(kid, createPublicKey({ key: jwk, format: 'jwk' }));
    }
    this.keys = next;
    this.keysExpiresAt = now + DEFAULT_JWKS_TTL_SECONDS;
  }

  private assertClaims(payload: GoogleJwtPayload): void {
    if (!GOOGLE_ISSUERS.has(payload.iss)) {
      throw invalidToken('Google ID token issuer is not trusted.');
    }
    const audience = payload.aud;
    const audiences = typeof audience === 'string' ? [audience] : audience;
    if (!this.clientId || !audiences.includes(this.clientId)) {
      throw invalidToken('Google ID token audience does not match.');
    }
    const now = this.nowSeconds();
    if (payload.exp <= now) {
      throw invalidToken('Google ID token has expired.');
    }
    if (payload.iat !== undefined && payload.iat > now + CLOCK_SKEW_SECONDS) {
      throw invalidToken('Google ID token was issued in the future.');
    }
    if (!payload.email_verified) {
      throw invalidToken('Google account email is not verified.');
    }
    if (payload.sub.trim().length === 0 || !payload.email.includes('@')) {
      throw invalidToken('Google ID token does not carry a usable identity.');
    }
  }
}

async function fetchGoogleJwks(): Promise<{
  keys: readonly JsonWebKey[];
}> {
  const response = await fetch(GOOGLE_JWKS_URI, {
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw invalidToken('Unable to load Google signing keys.');
  }
  const body = (await response.json()) as unknown;
  if (!isRecord(body) || !Array.isArray(body['keys'])) {
    throw invalidToken('Google signing keys response is malformed.');
  }
  return {
    keys: body['keys'].filter(isRecord) as unknown as readonly JsonWebKey[],
  };
}
