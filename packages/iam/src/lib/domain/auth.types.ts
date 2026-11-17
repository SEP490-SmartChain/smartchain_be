export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
/** v2 principal contract: every token must carry `actorScope` + this version. */
export const AUTH_CLAIM_VERSION = 2;
export const AUTH_ISSUER = 'orca';
export const AUTH_AUDIENCES: Readonly<Record<'access' | 'refresh', string>> = {
  access: 'orca:access',
  refresh: 'orca:refresh',
};
export const ACTOR_SCOPES = ['TENANT', 'PLATFORM'] as const;
export type ActorScope = (typeof ACTOR_SCOPES)[number];

/**
 * Scope is derived from the server-side owner identity, never from client
 * input: a null tenant means the principal acts in the platform scope.
 */
export function actorScopeOf(tenantId: string | null): ActorScope {
  return tenantId === null ? 'PLATFORM' : 'TENANT';
}
export const AUTH_ROLES = [
  'SUPER_ADMIN',
  'TENANT_ADMIN',
  'DISPATCHER',
  'ACCOUNTANT',
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
] as const;
export type AuthRole = (typeof AUTH_ROLES)[number];
/** Legacy codes stay in the wire type for migration diagnostics, never grants. */
export const ORCA_ROLES = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
] as const satisfies readonly AuthRole[];
export type OrcaRole = (typeof ORCA_ROLES)[number];
export interface AuthOwner {
  readonly userId: string;
  readonly tenantId: string | null;
}
export interface AuthProfile extends AuthOwner {
  /**
   * Scope of the freshly-read owner row, exposed additively so the frontend
   * can select the portal. Derived server-side, never trusted from a claim.
   */
  readonly actorScope: ActorScope;
  readonly email: string;
  readonly fullName: string;
  readonly phone: string | null;
  readonly avatarUrl: string | null;
  readonly roles: readonly AuthRole[];
  readonly permissions: readonly string[];
  /** Active assignments read from the database on every authenticated request. */
  readonly warehouseIds?: readonly string[];
  /** Live seller service state; no financial contract fields. Platform accounts have null. */
  readonly serviceStatus?:
    | 'PENDING_ACTIVATION'
    | 'ACTIVE'
    | 'SUSPENDED'
    | 'CLOSED'
    | null;
  /** Whether a seller user has attached a Google identity (`googleSub != null`). */
  readonly googleSubLinked?: boolean;
  /** Optimistic concurrency revision of the user row for profile/link edits. */
  readonly version?: number;
}
export interface LoginAccount extends AuthOwner {
  readonly passwordHash: string;
}
export interface AuthSession {
  readonly id: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly rememberSession: boolean;
}
export interface AuthPrincipal extends AuthProfile {
  readonly sessionId: string;
}
export interface SessionResult {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly user: AuthProfile;
  readonly refreshToken: string;
  readonly expiresAt: Date;
  readonly rememberSession: boolean;
}
export interface TokenClaims extends AuthOwner {
  readonly sessionId: string;
}
