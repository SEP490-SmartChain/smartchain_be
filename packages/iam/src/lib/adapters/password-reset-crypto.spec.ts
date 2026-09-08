import { createHash, createHmac } from 'node:crypto';

import { PasswordResetConfig } from '../config/password-reset.config';
import { ResetCommand, ResetOwner } from '../domain/password-reset.types';
import { PasswordResetCrypto } from './password-reset-crypto';

describe('PasswordResetCrypto', () => {
  const testSecret =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const testOrigin = 'https://app.smartchain.test';

  const mockConfig: PasswordResetConfig = {
    secret: testSecret,
    webOrigin: testOrigin,
    smtp: {
      host: '127.0.0.1',
      port: 1025,
      from: 'no-reply@smartchain.test',
      secure: false,
      requireTls: false,
    },
  };

  let crypto: PasswordResetCrypto;

  beforeEach(() => {
    crypto = new PasswordResetCrypto(mockConfig);
  });

  describe('newDeliveryId', () => {
    it('should generate valid UUID v4', () => {
      const id = crypto.newDeliveryId();
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
    });
  });

  describe('emailDigest', () => {
    it('should compute independent HMAC-SHA256 hex digest for email', () => {
      const email = 'Staff@example.com';
      const normalized = 'staff@example.com';
      const expectedContext = JSON.stringify([
        'smartchain.password-reset.email.v1',
        normalized,
      ]);
      const expected = createHmac('sha256', Buffer.from(testSecret, 'hex'))
        .update(expectedContext)
        .digest('hex');

      expect(crypto.emailDigest(email)).toBe(expected);
      expect(crypto.emailDigest('staff@example.com')).toBe(expected);
    });
  });

  describe('ipDigest', () => {
    it('should compute independent HMAC-SHA256 hex digest for IP', () => {
      const ip = ' 192.168.1.100 ';
      const expectedContext = JSON.stringify([
        'smartchain.password-reset.ip.v1',
        '192.168.1.100',
      ]);
      const expected = createHmac('sha256', Buffer.from(testSecret, 'hex'))
        .update(expectedContext)
        .digest('hex');

      expect(crypto.ipDigest(ip)).toBe(expected);
    });
  });

  describe('issue and hash', () => {
    const owner: ResetOwner = {
      userId: '74c99732-c128-4ad0-b072-a7a505b95874',
      tenantId: 'bf59bc6b-3129-4d64-9694-82ee1cb1e784',
    };

    const command: ResetCommand & { readonly target: ResetOwner } = {
      version: 1,
      deliveryId: '54b1f6d3-9bc0-4e3e-862d-9860b73ca593',
      requestId: 'req-1234',
      requestedAt: '2026-09-08T10:00:00.000Z',
      selectorDigest:
        'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899',
      target: owner,
    };

    it('should produce deterministic token matching independent computation', () => {
      const expectedContext = JSON.stringify([
        'smartchain.password-reset.v1',
        command.deliveryId,
        command.target.tenantId,
        command.target.userId,
        command.selectorDigest,
      ]);
      const expectedMac = createHmac('sha256', Buffer.from(testSecret, 'hex'))
        .update(expectedContext)
        .digest('base64url');
      const expectedToken = `${command.deliveryId}.${expectedMac}`;

      const token = crypto.issue(command);
      expect(token).toBe(expectedToken);
    });

    it('should not contain plaintext email, userId, or tenantId in token signature', () => {
      const token = crypto.issue(command);
      const signaturePart = token.split('.')[1] ?? '';
      expect(signaturePart).not.toContain(owner.userId);
      expect(signaturePart).not.toContain(owner.tenantId);
    });

    it('should produce different token when deliveryId, userId, tenantId, or secret changes', () => {
      const token1 = crypto.issue(command);

      const commandDifferentUser = {
        ...command,
        target: { ...owner, userId: '88888888-8888-4888-8888-888888888888' },
      };
      const token2 = crypto.issue(commandDifferentUser);
      expect(token1).not.toBe(token2);

      const commandDifferentTenant = {
        ...command,
        target: { ...owner, tenantId: '99999999-9999-4999-9999-999999999999' },
      };
      const token3 = crypto.issue(commandDifferentTenant);
      expect(token1).not.toBe(token3);

      const cryptoDifferentSecret = new PasswordResetCrypto({
        ...mockConfig,
        secret:
          'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
      });
      const token4 = cryptoDifferentSecret.issue(command);
      expect(token1).not.toBe(token4);
    });

    it('should compute SHA256 hex hash for token that differs from plaintext', () => {
      const token = crypto.issue(command);
      const hash = crypto.hash(token);

      const expectedHash = createHash('sha256').update(token).digest('hex');
      expect(hash).toBe(expectedHash);
      expect(hash).not.toBe(token);
      expect(hash).toHaveLength(64);
    });
  });

  describe('buildLink', () => {
    it('should construct URL with origin, /reset-password path, and token in hash fragment', () => {
      const token = 'sample-delivery-id.sample-signature';
      const link = crypto.buildLink(token);

      expect(link).toBe(
        'https://app.smartchain.test/reset-password#token=sample-delivery-id.sample-signature',
      );
      const parsed = new URL(link);
      expect(parsed.origin).toBe(testOrigin);
      expect(parsed.pathname).toBe('/reset-password');
      expect(parsed.search).toBe('');
      expect(parsed.hash).toBe('#token=sample-delivery-id.sample-signature');
    });
  });

  describe('verify', () => {
    const owner: ResetOwner = {
      userId: '74c99732-c128-4ad0-b072-a7a505b95874',
      tenantId: 'bf59bc6b-3129-4d64-9694-82ee1cb1e784',
    };

    let command: ResetCommand & { readonly target: ResetOwner };

    beforeEach(() => {
      command = {
        version: 1,
        deliveryId: '54b1f6d3-9bc0-4e3e-862d-9860b73ca593',
        requestId: 'req-1234',
        requestedAt: '2026-09-08T10:00:00.000Z',
        selectorDigest: crypto.emailDigest('user@example.com'),
        target: owner,
      };
    });

    it('should return true for a valid token issued for the same target', () => {
      const token = crypto.issue(command);
      const isValid = crypto.verify(token, {
        tenantId: command.target.tenantId,
        userId: command.target.userId,
        email: 'User@example.com', // case-insensitive check
      });
      expect(isValid).toBe(true);
    });

    it('should return false if token signature is tampered', () => {
      const token = crypto.issue(command);
      const tampered = token.slice(0, -4) + 'abcd';
      const isValid = crypto.verify(tampered, {
        tenantId: command.target.tenantId,
        userId: command.target.userId,
        email: 'user@example.com',
      });
      expect(isValid).toBe(false);
    });

    it('should return false if tenantId does not match', () => {
      const token = crypto.issue(command);
      const isValid = crypto.verify(token, {
        tenantId: '99999999-9999-4999-9999-999999999999',
        userId: command.target.userId,
        email: 'user@example.com',
      });
      expect(isValid).toBe(false);
    });

    it('should return false if userId does not match', () => {
      const token = crypto.issue(command);
      const isValid = crypto.verify(token, {
        tenantId: command.target.tenantId,
        userId: '88888888-8888-4888-8888-888888888888',
        email: 'user@example.com',
      });
      expect(isValid).toBe(false);
    });

    it('should return false if email does not match', () => {
      const token = crypto.issue(command);
      const isValid = crypto.verify(token, {
        tenantId: command.target.tenantId,
        userId: command.target.userId,
        email: 'other@example.com',
      });
      expect(isValid).toBe(false);
    });

    it('should return false for malformed tokens without dot or empty parts', () => {
      expect(
        crypto.verify('not-a-valid-token', {
          tenantId: command.target.tenantId,
          userId: command.target.userId,
          email: 'user@example.com',
        }),
      ).toBe(false);
      expect(
        crypto.verify('.signature', {
          tenantId: command.target.tenantId,
          userId: command.target.userId,
          email: 'user@example.com',
        }),
      ).toBe(false);
      expect(
        crypto.verify('deliveryId.', {
          tenantId: command.target.tenantId,
          userId: command.target.userId,
          email: 'user@example.com',
        }),
      ).toBe(false);
    });
  });
});
