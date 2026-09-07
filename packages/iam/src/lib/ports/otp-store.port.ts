export abstract class OtpStore {
  abstract setOtp(
    email: string,
    otp: string,
    ttlSeconds: number,
  ): Promise<void>;
  abstract getOtp(email: string): Promise<string | null>;
  abstract deleteOtp(email: string): Promise<void>;

  abstract setCooldown(email: string, ttlSeconds: number): Promise<void>;
  abstract getCooldown(email: string): Promise<number | null>;

  abstract setVerified(email: string, ttlSeconds: number): Promise<void>;
  abstract isVerified(email: string): Promise<boolean>;
  abstract consumeVerified(email: string): Promise<void>;
}
