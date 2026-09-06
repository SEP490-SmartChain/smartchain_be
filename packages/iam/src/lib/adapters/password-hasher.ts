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
    const matches = await verify(
      passwordHash ?? (await this.dummyHash),
      password,
    );
    return passwordHash !== undefined && matches;
  }
}
