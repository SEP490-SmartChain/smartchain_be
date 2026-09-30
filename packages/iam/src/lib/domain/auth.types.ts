export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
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
export interface AuthOwner {
  readonly userId: string;
  readonly tenantId: string | null;
}
export interface AuthProfile extends AuthOwner {
  readonly email: string;
  readonly fullName: string;
  readonly phone: string | null;
  readonly avatarUrl: string | null;
  readonly roles: readonly AuthRole[];
  readonly permissions: readonly string[];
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
