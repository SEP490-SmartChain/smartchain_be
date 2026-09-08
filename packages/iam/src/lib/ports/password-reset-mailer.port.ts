export interface ResetMail {
  readonly deliveryId: string;
  readonly requestId: string;
  readonly toEmail: string;
  readonly resetUrl: string;
  readonly expiresAt: Date;
}

export abstract class PasswordResetMailer {
  abstract send(input: ResetMail): Promise<void>;
}
