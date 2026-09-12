import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RequestPasswordResetDto } from './request-password-reset.dto';

describe('RequestPasswordResetDto', () => {
  it('should normalize uppercase and trimmed email', async () => {
    const dto = plainToInstance(RequestPasswordResetDto, {
      email: '  User@Example.COM  ',
    });

    expect(dto.email).toBe('user@example.com');
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('should reject invalid email format', async () => {
    const dto = plainToInstance(RequestPasswordResetDto, {
      email: 'not-an-email',
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]?.property).toBe('email');
  });

  it('should reject email longer than 254 characters', async () => {
    const longEmail = `${'a'.repeat(245)}@example.com`; // > 254 chars
    const dto = plainToInstance(RequestPasswordResetDto, {
      email: longEmail,
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('should reject empty or whitespace-only email', async () => {
    const dto = plainToInstance(RequestPasswordResetDto, {
      email: '   ',
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('should reject non-string email', async () => {
    const dto = plainToInstance(RequestPasswordResetDto, {
      email: 12345,
    });

    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
  });
});
