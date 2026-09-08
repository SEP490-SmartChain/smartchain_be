import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ResetPasswordDto } from './reset-password.dto';

describe('ResetPasswordDto', () => {
  const validToken =
    '54b1f6d3-9bc0-4e3e-862d-9860b73ca593.dGhpcy1pcy1hLXNhbXBsZS1zaWduYXR1cmU';
  const validPassword = 'ValidPassword@123';

  it('should accept valid token and complex password', async () => {
    const dto = plainToInstance(ResetPasswordDto, {
      token: validToken,
      newPassword: validPassword,
    });

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('should reject invalid token format (missing dot or signature)', async () => {
    const dto = plainToInstance(ResetPasswordDto, {
      token: 'not-a-valid-token-format',
      newPassword: validPassword,
    });

    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'token')).toBe(true);
  });

  it('should reject empty token', async () => {
    const dto = plainToInstance(ResetPasswordDto, {
      token: '',
      newPassword: validPassword,
    });

    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'token')).toBe(true);
  });

  it('should reject short password (< 8 chars)', async () => {
    const dto = plainToInstance(ResetPasswordDto, {
      token: validToken,
      newPassword: 'Short1!',
    });

    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'newPassword')).toBe(true);
  });

  it('should reject password without special character', async () => {
    const dto = plainToInstance(ResetPasswordDto, {
      token: validToken,
      newPassword: 'Password123',
    });

    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'newPassword')).toBe(true);
  });

  it('should reject password without uppercase', async () => {
    const dto = plainToInstance(ResetPasswordDto, {
      token: validToken,
      newPassword: 'password@123',
    });

    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'newPassword')).toBe(true);
  });

  it('should reject password without digits', async () => {
    const dto = plainToInstance(ResetPasswordDto, {
      token: validToken,
      newPassword: 'Password!@#',
    });

    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'newPassword')).toBe(true);
  });
});
