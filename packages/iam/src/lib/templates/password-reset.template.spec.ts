import {
  PASSWORD_RESET_SUBJECT,
  formatUtcDateTime,
  renderPasswordResetMail,
} from './password-reset.template';

describe('password-reset.template', () => {
  const expiresAt = new Date('2026-09-08T12:30:45.123Z');
  const resetUrl =
    'https://app.example.com/reset-password#token=test-delivery-id.signature';

  it('renders subject without any token or PII', () => {
    const rendered = renderPasswordResetMail({ resetUrl, expiresAt });
    expect(rendered.subject).toBe(PASSWORD_RESET_SUBJECT);
    expect(rendered.subject).not.toContain('token');
    expect(rendered.subject).not.toContain('test-delivery-id');
  });

  it('escapes HTML special characters in resetUrl', () => {
    const maliciousUrl =
      'https://app.example.com/reset#token="><script>alert(1)</script>';
    const rendered = renderPasswordResetMail({
      resetUrl: maliciousUrl,
      expiresAt,
    });

    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('formats UTC date correctly', () => {
    expect(formatUtcDateTime(expiresAt)).toBe('2026-09-08 12:30:45');
  });

  it('includes UTC expiration and URL in both HTML and text versions', () => {
    const rendered = renderPasswordResetMail({ resetUrl, expiresAt });

    expect(rendered.html).toContain('2026-09-08 12:30:45 (UTC)');
    expect(rendered.html).toContain('test-delivery-id.signature');
    expect(rendered.text).toContain('2026-09-08 12:30:45 (UTC)');
    expect(rendered.text).toContain(resetUrl);
  });
});
