import { Injectable } from '@nestjs/common';
import { argon2id, hash, verify } from 'argon2';

@Injectable()
export class PasswordHasher {
  private readonly dummyHash = hash('not-an-account-password', {
    type: argon2id,
  });

  hash(password: string): Promise<string> {
    return hash(password, { type: argon2id });
  }

  async verify(
    passwordHash: string | undefined,
    password: string,
  ): Promise<boolean> {
    // Google-onboarded users keep `passwordHash: ''` (no password ever set).
    // argon2.verify('') throws ("pchstr must contain a $"), so verify against
    // the dummy hash to stay constant-time and fail closed.
    const hasValidHash =
      typeof passwordHash === 'string' && passwordHash.startsWith('$argon2');
    if (!hasValidHash) {
      await verify(await this.dummyHash, password);
      return false;
    }
    return verify(passwordHash, password);
  }
}
