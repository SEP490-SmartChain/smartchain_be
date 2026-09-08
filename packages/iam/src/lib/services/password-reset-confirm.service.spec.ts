import type { PasswordHasher } from '../adapters/password-hasher';
import type { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import type { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetConfirmService } from './password-reset-confirm.service';

describe('PasswordResetConfirmService', () => {
  let repository: jest.Mocked<PasswordResetRepository>;
  let crypto: jest.Mocked<PasswordResetCrypto>;
  let hasher: jest.Mocked<PasswordHasher>;
  let service: PasswordResetConfirmService;

  const validDeliveryId = '54b1f6d3-9bc0-4e3e-862d-9860b73ca593';
  const validSignature = 'dGhpcy1pcy1hLXNhbXBsZS1zaWduYXR1cmU';
  const validToken = `${validDeliveryId}.${validSignature}`;
  const validNewPassword = 'NewValidPassword@123';

  const mockTokenRecord = {
    id: validDeliveryId,
    userId: 'user-123',
    tenantId: 'tenant-456',
    tokenHash: 'expected-token-hash',
    expiresAt: new Date(Date.now() + 600000), // 10 minutes in future
    usedAt: null,
    user: {
      id: 'user-123',
      email: 'user@example.com',
      status: 'ACTIVE',
      deletedAt: null,
      tenant: {
        id: 'tenant-456',
        status: 'ACTIVE',
        deletedAt: null,
      },
    },
  };

  beforeEach(() => {
    repository = {
      findTokenForRedemption: jest.fn().mockResolvedValue(mockTokenRecord),
      redeemPassword: jest.fn().mockResolvedValue(undefined),
      findTarget: jest.fn(),
      prepare: jest.fn(),
      loadReadyRecipient: jest.fn(),
      markPublished: jest.fn(),
      recordFailure: jest.fn(),
    } as unknown as jest.Mocked<PasswordResetRepository>;

    crypto = {
      hash: jest.fn().mockReturnValue('expected-token-hash'),
      verify: jest.fn().mockReturnValue(true),
    } as unknown as jest.Mocked<PasswordResetCrypto>;

    hasher = {
      hash: jest.fn().mockResolvedValue('argon2-new-password-hash'),
      verify: jest.fn(),
    } as unknown as jest.Mocked<PasswordHasher>;

    service = new PasswordResetConfirmService(repository, crypto, hasher);
  });

  it('should successfully reset password when token is valid and active', async () => {
    const result = await service.confirm({
      token: validToken,
      newPassword: validNewPassword,
    });

    expect(result).toEqual({ messageKey: 'auth.passwordResetSuccess' });
    expect(repository.findTokenForRedemption).toHaveBeenCalledWith(
      validDeliveryId,
    );
    expect(crypto.hash).toHaveBeenCalledWith(validToken);
    expect(crypto.verify).toHaveBeenCalledWith(validToken, {
      tenantId: 'tenant-456',
      userId: 'user-123',
      email: 'user@example.com',
    });
    expect(hasher.hash).toHaveBeenCalledWith(validNewPassword);
    expect(repository.redeemPassword).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: validDeliveryId,
        tenantId: 'tenant-456',
        userId: 'user-123',
        newPasswordHash: 'argon2-new-password-hash',
        now: expect.any(Date),
      }),
    );
  });

  it('should throw when token is malformed', async () => {
    await expect(
      service.confirm({ token: 'no-dot-token', newPassword: validNewPassword }),
    ).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_INVALID_TOKEN',
    });
  });

  it('should throw when token is not found in database', async () => {
    repository.findTokenForRedemption.mockResolvedValueOnce(null);

    await expect(
      service.confirm({ token: validToken, newPassword: validNewPassword }),
    ).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_INVALID_TOKEN',
    });
  });

  it('should throw when token has already been used', async () => {
    repository.findTokenForRedemption.mockResolvedValueOnce({
      ...mockTokenRecord,
      usedAt: new Date(Date.now() - 5000),
    });

    await expect(
      service.confirm({ token: validToken, newPassword: validNewPassword }),
    ).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_TOKEN_ALREADY_USED',
    });
  });

  it('should throw when token has expired', async () => {
    repository.findTokenForRedemption.mockResolvedValueOnce({
      ...mockTokenRecord,
      expiresAt: new Date(Date.now() - 5000),
    });

    await expect(
      service.confirm({ token: validToken, newPassword: validNewPassword }),
    ).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_TOKEN_EXPIRED',
    });
  });

  it('should throw when user or workspace is not active', async () => {
    repository.findTokenForRedemption.mockResolvedValueOnce({
      ...mockTokenRecord,
      user: {
        ...mockTokenRecord.user,
        status: 'LOCKED',
      },
    });

    await expect(
      service.confirm({ token: validToken, newPassword: validNewPassword }),
    ).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_INVALID_TOKEN',
    });
  });

  it('should throw when token hash does not match record in database', async () => {
    crypto.hash.mockReturnValueOnce('different-hash');

    await expect(
      service.confirm({ token: validToken, newPassword: validNewPassword }),
    ).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_INVALID_TOKEN',
    });
  });

  it('should throw when HMAC signature verification fails', async () => {
    crypto.verify.mockReturnValueOnce(false);

    await expect(
      service.confirm({ token: validToken, newPassword: validNewPassword }),
    ).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_INVALID_TOKEN',
    });
  });
});
