import type {
  AuthOwner,
  AuthProfile,
  AuthSession,
  LoginAccount,
} from '../domain/auth.types';

export abstract class AuthRepository {
  abstract findAccounts(
    email: string,
    workspaceSlug?: string,
  ): Promise<readonly LoginAccount[]>;
  abstract createSession(
    owner: AuthOwner,
    session: AuthSession,
    now: Date,
  ): Promise<AuthProfile>;
  abstract rotateSession(
    owner: AuthOwner,
    sessionId: string,
    oldHash: string,
    newHash: string,
    now: Date,
  ): Promise<{ user: AuthProfile; session: AuthSession }>;
  abstract findSession(
    owner: AuthOwner,
    sessionId: string,
    now: Date,
  ): Promise<{ user: AuthProfile; session: AuthSession }>;
  abstract revokeSession(
    owner: AuthOwner,
    sessionId: string,
    now: Date,
  ): Promise<void>;
}
