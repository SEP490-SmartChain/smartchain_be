import Handlebars from 'handlebars';

export const PASSWORD_RESET_SUBJECT = '[SmartChain] Đặt lại mật khẩu';

export const PASSWORD_RESET_HTML_SOURCE = `
<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <title>Đặt lại mật khẩu SmartChain</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #1e293b; max-width: 600px; margin: 0 auto; padding: 24px;">
  <h1 style="color: #0f172a; font-size: 20px; font-weight: 600; margin-bottom: 16px;">Đặt lại mật khẩu SmartChain</h1>
  <p style="margin-bottom: 16px;">Chúng tôi đã nhận được yêu cầu đặt lại mật khẩu cho tài khoản của bạn.</p>
  <p style="margin-bottom: 24px;">
    <a href="{{resetUrl}}" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 500;">Đặt lại mật khẩu</a>
  </p>
  <p style="font-size: 14px; color: #64748b; margin-bottom: 12px;">Liên kết hết hạn lúc {{expiresAtUtc}} (UTC).</p>
  <p style="font-size: 14px; color: #64748b; margin-bottom: 0;">Nếu bạn không gửi yêu cầu này, hãy bỏ qua email. Mật khẩu hiện tại vẫn giữ nguyên.</p>
</body>
</html>
`.trim();

const compiledTemplate = Handlebars.compile(PASSWORD_RESET_HTML_SOURCE, {
  noEscape: false,
});

export function formatUtcDateTime(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

export function renderPasswordResetHtml(data: {
  resetUrl: string;
  expiresAtUtc: string;
}): string {
  return compiledTemplate(data);
}

export function renderPasswordResetText(data: {
  resetUrl: string;
  expiresAtUtc: string;
}): string {
  return [
    'Đặt lại mật khẩu SmartChain',
    '',
    'Chúng tôi đã nhận được yêu cầu đặt lại mật khẩu cho tài khoản của bạn.',
    '',
    'Đặt lại mật khẩu:',
    data.resetUrl,
    '',
    `Liên kết hết hạn lúc ${data.expiresAtUtc} (UTC).`,
    'Nếu bạn không gửi yêu cầu này, hãy bỏ qua email. Mật khẩu hiện tại vẫn giữ nguyên.',
  ].join('\n');
}

export function renderPasswordResetMail(input: {
  resetUrl: string;
  expiresAt: Date;
}): {
  subject: string;
  html: string;
  text: string;
} {
  const expiresAtUtc = formatUtcDateTime(input.expiresAt);
  const data = {
    resetUrl: input.resetUrl,
    expiresAtUtc,
  };
  return {
    subject: PASSWORD_RESET_SUBJECT,
    html: renderPasswordResetHtml(data),
    text: renderPasswordResetText(data),
  };
}
