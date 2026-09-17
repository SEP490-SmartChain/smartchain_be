import { ConfigService } from '@nestjs/config';
import { Injectable } from '@nestjs/common';

import {
  credentialDecryptFailed,
  credentialEncryptionKeyInvalid,
} from '../domain/carrier-credential.errors';
import {
  decryptCredentials,
  encryptCredentials,
  generateMaskedPreview,
  isEncryptedPayload,
  parseCredentialEncryptionKey,
  type EncryptedPayload,
} from '../utils/credential-crypto.util';

@Injectable()
export class CredentialCrypto {
  constructor(private readonly config: ConfigService) {}

  encrypt(data: Readonly<Record<string, string>>): EncryptedPayload {
    return encryptCredentials(data, this.readKey());
  }

  decrypt(payload: unknown): Record<string, unknown> {
    if (!isEncryptedPayload(payload)) {
      throw credentialDecryptFailed();
    }
    try {
      return decryptCredentials(payload, this.readKey());
    } catch (error: unknown) {
      throw credentialDecryptFailed(error);
    }
  }

  mask(carrierCode: string, token: string): string {
    return generateMaskedPreview(carrierCode, token);
  }

  private readKey(): Buffer {
    let hexKey = this.config.get<string>('CREDENTIAL_ENCRYPTION_KEY')?.trim();
    if (!hexKey) {
      const nodeEnv = this.config.get<string>('NODE_ENV');
      if (nodeEnv === 'test') {
        // Fallback ONLY in automated test (Jest) environments.
        // dev/staging/production MUST set CREDENTIAL_ENCRYPTION_KEY explicitly —
        // missing key causes startup failure to prevent silent plaintext exposure.
        hexKey =
          '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      }
    }
    try {
      return parseCredentialEncryptionKey(hexKey ?? '');
    } catch {
      throw credentialEncryptionKeyInvalid();
    }
  }
}
