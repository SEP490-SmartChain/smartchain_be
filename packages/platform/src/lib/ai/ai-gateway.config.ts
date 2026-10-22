import type { ConfigService } from '@nestjs/config';

export function aiEnabled(config: ConfigService): boolean {
  const value = config.get<unknown>('AI_ENABLED');
  return value === true || value === 'true';
}

export function aiInteger(
  config: ConfigService,
  key: string,
  fallback: number,
  maximum: number,
): number {
  const value = Number(config.get<unknown>(key) ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error('AI configuration is invalid.');
  }
  return value;
}

export function aiModel(config: ConfigService): string {
  const model = config.get<unknown>('AI_MODEL');
  if (
    typeof model !== 'string' ||
    !/^claude-[A-Za-z0-9._-]{1,120}$/.test(model)
  ) {
    throw new Error('A reviewed, pinned Claude model is required.');
  }
  return model;
}
