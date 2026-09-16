import Handlebars from 'handlebars';

export const STAFF_INVITATION_SUBJECT =
  '[SmartChain] Bạn được mời tham gia workspace';

export const STAFF_INVITATION_HTML_SOURCE = `
<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <title>Lời mời tham gia SmartChain</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #1e293b; max-width: 600px; margin: 0 auto; padding: 24px;">
  <h1 style="color: #0f172a; font-size: 20px; font-weight: 600; margin-bottom: 16px;">Lời mời tham gia SmartChain</h1>
  <p style="margin-bottom: 16px;">Chào {{fullName}},</p>
  <p style="margin-bottom: 16px;">Bạn đã được mời tham gia hệ thống quản lý kho SmartChain. Vui lòng nhấp vào liên kết dưới đây để thiết lập mật khẩu và đăng nhập:</p>
  <p style="margin-bottom: 24px;">
    <a href="{{inviteUrl}}" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 500;">Thiết lập mật khẩu</a>
  </p>
  <p style="font-size: 14px; color: #64748b; margin-bottom: 12px;">Liên kết hết hạn lúc {{expiresAtUtc}} (UTC).</p>
  <p style="font-size: 14px; color: #64748b; margin-bottom: 0;">Nếu bạn không biết về lời mời này, hãy bỏ qua email.</p>
</body>
</html>
`.trim();

export const staffInvitationTemplate = Handlebars.compile(
  STAFF_INVITATION_HTML_SOURCE,
  {
    noEscape: false,
  },
);
