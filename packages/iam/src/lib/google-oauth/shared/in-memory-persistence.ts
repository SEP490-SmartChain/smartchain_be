import {
  COLLECTIONS,
  type CollectionMap,
  type CollectionName,
  type CollectionPort,
  type ContentPersistence,
  type GoogleIdentityVerifierPort,
  type GoogleOnboardingClaims,
  type GoogleOnboardingTokenPort,
  type GooglePublicConfigDto,
  type PersistenceLoginIdentity,
  type TenantSuspensionCheckPort,
  type VerifiedGoogleIdentity,
  GoogleOAuthDomainError,
  contentHash,
} from './entities';

export const GOOGLE_PERSISTENCE_TOKEN = Symbol('GOOGLE_PERSISTENCE_TOKEN');
export const GOOGLE_CLOCK_TOKEN = Symbol('GOOGLE_CLOCK_TOKEN');
export const GOOGLE_IDENTITY_VERIFIER_TOKEN = Symbol(
  'GOOGLE_IDENTITY_VERIFIER_TOKEN',
);
export const GOOGLE_ONBOARDING_TOKEN_PORT = Symbol(
  'GOOGLE_ONBOARDING_TOKEN_PORT',
);
export const TENANT_SUSPENSION_CHECK_PORT = Symbol(
  'TENANT_SUSPENSION_CHECK_PORT',
);

export interface GoogleOAuthClockPort {
  now(): Date;
  nowIso(): string;
}

class InMemoryCollectionPort<T extends { readonly id: string }>
  implements CollectionPort<T>
{
  constructor(private readonly store: Map<string, T>) {}

  async findById(id: string): Promise<T | null> {
    return this.store.get(id) ?? null;
  }

  async findOne(predicate: (doc: T) => boolean): Promise<T | null> {
    for (const doc of this.store.values()) {
      if (predicate(doc)) {
        return doc;
      }
    }
    return null;
  }

  async findMany(predicate: (doc: T) => boolean): Promise<readonly T[]> {
    const results: T[] = [];
    for (const doc of this.store.values()) {
      if (predicate(doc)) {
        results.push(doc);
      }
    }
    return results;
  }

  async insert(doc: T): Promise<T> {
    if (this.store.has(doc.id)) {
      throw new GoogleOAuthDomainError(
        409,
        'AUTH.DUPLICATE_DOCUMENT_ID',
        `Document ${doc.id} already exists.`,
      );
    }
    this.store.set(doc.id, doc);
    return doc;
  }

  async update(id: string, updater: (current: T) => T): Promise<T> {
    const existing = this.store.get(id);
    if (!existing) {
      throw new GoogleOAuthDomainError(
        404,
        'AUTH.DOCUMENT_NOT_FOUND',
        `Document ${id} does not exist.`,
      );
    }
    const updated = updater(existing);
    this.store.set(id, updated);
    return updated;
  }

  async updateMany(
    predicate: (doc: T) => boolean,
    updater: (current: T) => T,
  ): Promise<number> {
    let count = 0;
    for (const [id, doc] of this.store.entries()) {
      if (predicate(doc)) {
        this.store.set(id, updater(doc));
        count += 1;
      }
    }
    return count;
  }
}

export class InMemoryGoogleOAuthPersistence implements ContentPersistence {
  private readonly stores = new Map<
    CollectionName,
    Map<string, CollectionMap[CollectionName]>
  >();

  constructor() {
    for (const name of Object.values(COLLECTIONS)) {
      this.stores.set(name, new Map());
    }
  }

  collection<K extends keyof CollectionMap>(
    name: K,
  ): CollectionPort<CollectionMap[K]> {
    let store = this.stores.get(name);
    if (!store) {
      store = new Map();
      this.stores.set(name, store);
    }
    return new InMemoryCollectionPort(
      store as unknown as Map<string, CollectionMap[K]>,
    );
  }

  forLoginIdentity(_identity: PersistenceLoginIdentity): ContentPersistence {
    // The in-memory store has no RLS; identity scoping is a no-op.
    return this;
  }

  async runInTransaction<R>(
    _lockKey: string,
    fn: (tx: ContentPersistence) => Promise<R>,
  ): Promise<R> {
    const snapshot = new Map<
      CollectionName,
      Map<string, CollectionMap[CollectionName]>
    >();
    for (const [k, v] of this.stores.entries()) {
      snapshot.set(k, new Map(v));
    }
    try {
      return await fn(this);
    } catch (err) {
      this.stores.clear();
      for (const [k, v] of snapshot.entries()) {
        this.stores.set(k, v);
      }
      throw err;
    }
  }
}

export class FakeGoogleIdentityVerifier implements GoogleIdentityVerifierPort {
  private readonly validTokens = new Map<string, VerifiedGoogleIdentity>();
  private clientId: string | null =
    '1234567890-orca-user.apps.googleusercontent.com';

  registerValidToken(idToken: string, identity: VerifiedGoogleIdentity): void {
    this.validTokens.set(idToken, identity);
  }

  setClientId(clientId: string | null): void {
    this.clientId = clientId;
  }

  getPublicConfig(): GooglePublicConfigDto {
    return {
      enabled: Boolean(this.clientId),
      clientId: this.clientId,
    };
  }

  async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
    const trimmed = idToken.trim();
    const found = this.validTokens.get(trimmed);
    if (!found || !found.emailVerified) {
      throw new GoogleOAuthDomainError(
        401,
        'AUTH.GOOGLE_TOKEN_INVALID',
        'Invalid or expired Google ID token.',
        'auth.googleTokenInvalid',
      );
    }
    return found;
  }
}

export class FakeGoogleOnboardingTokenAdapter
  implements GoogleOnboardingTokenPort
{
  private readonly tokens = new Map<string, GoogleOnboardingClaims>();

  constructor(private readonly clock: GoogleOAuthClockPort) {}

  issue(
    claims: Omit<GoogleOnboardingClaims, 'issuedAt' | 'expiresAt'>,
  ): string {
    const nowSec = Math.floor(this.clock.now().getTime() / 1000);
    const fullClaims: GoogleOnboardingClaims = {
      ...claims,
      issuedAt: nowSec,
      expiresAt: nowSec + 900,
    };
    const token = `onboarding.${contentHash(fullClaims)}`;
    this.tokens.set(token, fullClaims);
    return token;
  }

  verify(token: string): GoogleOnboardingClaims {
    const claims = this.tokens.get(token);
    const nowSec = Math.floor(this.clock.now().getTime() / 1000);
    if (!claims || claims.expiresAt <= nowSec) {
      throw new GoogleOAuthDomainError(
        401,
        'AUTH.ONBOARDING_TOKEN_EXPIRED',
        'Google onboarding session has expired or is invalid.',
        'auth.onboardingTokenExpired',
      );
    }
    return claims;
  }
}

export class FakeTenantSuspensionCheck implements TenantSuspensionCheckPort {
  private readonly blacklistedTenants = new Set<string>();

  blacklistTenant(tenantId: string): void {
    this.blacklistedTenants.add(tenantId);
  }

  async isTenantBlacklisted(tenantId: string): Promise<boolean> {
    return this.blacklistedTenants.has(tenantId);
  }
}

export interface CreateTestAppOptions<TControllers, TProviders> {
  readonly controllers: readonly TControllers[];
  readonly providers: readonly TProviders[];
  readonly nowIso?: string;
}

export interface TestAppHarness {
  readonly persistence: InMemoryGoogleOAuthPersistence;
  readonly clock: GoogleOAuthClockPort;
  readonly googleVerifier: FakeGoogleIdentityVerifier;
  readonly onboardingTokens: FakeGoogleOnboardingTokenAdapter;
  readonly suspensionCheck: FakeTenantSuspensionCheck;
  setNowIso(iso: string): void;
  get<T>(typeOrToken: new (...args: never[]) => T): T;
}

export function createTestApp<
  TControllers extends new (...args: never[]) => object,
  TProviders extends new (...args: never[]) => object,
>(options: CreateTestAppOptions<TControllers, TProviders>): TestAppHarness {
  const persistence = new InMemoryGoogleOAuthPersistence();
  let currentIso = options.nowIso ?? '2026-11-15T14:00:00.000Z';
  const clock: GoogleOAuthClockPort = {
    now: () => new Date(currentIso),
    nowIso: () => currentIso,
  };
  const googleVerifier = new FakeGoogleIdentityVerifier();
  const onboardingTokens = new FakeGoogleOnboardingTokenAdapter(clock);
  const suspensionCheck = new FakeTenantSuspensionCheck();
  const instances = new Map<unknown, unknown>();

  instances.set(GOOGLE_PERSISTENCE_TOKEN, persistence);
  instances.set(GOOGLE_CLOCK_TOKEN, clock);
  instances.set(GOOGLE_IDENTITY_VERIFIER_TOKEN, googleVerifier);
  instances.set(GOOGLE_ONBOARDING_TOKEN_PORT, onboardingTokens);
  instances.set(TENANT_SUSPENSION_CHECK_PORT, suspensionCheck);

  for (const ProviderCls of options.providers) {
    const Ctor = ProviderCls as unknown as new (
      p: ContentPersistence,
      c: GoogleOAuthClockPort,
      v: GoogleIdentityVerifierPort,
      o: GoogleOnboardingTokenPort,
      s: TenantSuspensionCheckPort,
    ) => unknown;
    const instance = new Ctor(
      persistence,
      clock,
      googleVerifier,
      onboardingTokens,
      suspensionCheck,
    );
    instances.set(ProviderCls, instance);
  }

  for (const ControllerCls of options.controllers) {
    const providerInstances = options.providers.map((p) => instances.get(p));
    const Ctor = ControllerCls as unknown as new (
      ...deps: unknown[]
    ) => unknown;
    const instance = new Ctor(
      ...providerInstances,
      persistence,
      clock,
      googleVerifier,
      onboardingTokens,
      suspensionCheck,
    );
    instances.set(ControllerCls, instance);
  }

  return {
    persistence,
    clock,
    googleVerifier,
    onboardingTokens,
    suspensionCheck,
    setNowIso(iso: string) {
      currentIso = iso;
    },
    get<T>(typeOrToken: new (...args: never[]) => T): T {
      const found = instances.get(typeOrToken);
      if (!found) {
        throw new Error(
          `Type or token ${typeOrToken.name} not registered in createTestApp`,
        );
      }
      return found as T;
    },
  };
}
