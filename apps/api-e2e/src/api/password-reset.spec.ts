import 'dotenv/config';
import axios, { AxiosError } from 'axios';

interface PasswordResetEnvelope {
  success: boolean;
  data?: {
    messageKey: string;
  };
  error?: {
    code: string;
    message: string;
  };
  meta?: {
    requestId: string;
    timestamp: string;
    path: string;
  };
}

const validOrigin =
  process.env['AUTH_WEB_ORIGIN'] && process.env['AUTH_WEB_ORIGIN'].trim()
    ? process.env['AUTH_WEB_ORIGIN'].trim()
    : 'http://localhost:2324';

describe('POST /api/v1/auth/password-reset-requests (E2E)', () => {
  const endpoint = '/api/v1/auth/password-reset-requests';

  it('returns generic 200 success envelope with Cache-Control: no-store', async () => {
    const res = await axios.post<PasswordResetEnvelope>(
      endpoint,
      { email: 'e2e-user@example.test' },
      {
        headers: {
          'Content-Type': 'application/json',
          Origin: validOrigin,
        },
      },
    );

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.data).toMatchObject({
      success: true,
      data: {
        messageKey: 'auth.passwordResetRequested',
      },
    });
  });

  it('returns 400 when email is malformed', async () => {
    try {
      await axios.post(
        endpoint,
        { email: 'invalid-email-format' },
        {
          headers: {
            'Content-Type': 'application/json',
            Origin: validOrigin,
          },
        },
      );
      fail('Expected 400 error');
    } catch (err) {
      const error = err as AxiosError<PasswordResetEnvelope>;
      expect(error.response?.status).toBe(400);
      expect(error.response?.data).toMatchObject({
        success: false,
        error: {
          code: 'VALIDATION.INVALID_REQUEST',
        },
      });
    }
  });

  it('returns 403 when origin header is not allowed', async () => {
    try {
      await axios.post(
        endpoint,
        { email: 'user@example.test' },
        {
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.unauthorized-origin.com',
          },
        },
      );
      fail('Expected 403 error');
    } catch (err) {
      const error = err as AxiosError<PasswordResetEnvelope>;
      expect(error.response?.status).toBe(403);
    }
  });
});
