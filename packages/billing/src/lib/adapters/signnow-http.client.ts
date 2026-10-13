import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { commercialError } from '../domain/commercial.errors';

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const ALLOWED_API_ORIGINS = [
  'https://api.signnow.com',
  'https://api-eval.signnow.com',
];

/** Provider responses/headers never enter logs or errors; credentials stay server-side. */
@Injectable()
export class SignNowHttpClient {
  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(this.config.get<string>('SIGNNOW_ACCESS_TOKEN')?.trim());
  }

  environment(): string {
    return this.origin();
  }

  private origin(): string {
    const configured = this.config
      .get<string>('SIGNNOW_API_BASE_URL', 'https://api-eval.signnow.com')
      .replace(/\/$/, '');
    if (!ALLOWED_API_ORIGINS.includes(configured)) {
      throw commercialError(
        'SIGNNOW_CONFIG_INVALID',
        'Configure an approved signNow API origin.',
        'DEPENDENCY_UNAVAILABLE',
      );
    }
    return configured;
  }

  async request(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ): Promise<Uint8Array> {
    const token = this.config.get<string>('SIGNNOW_ACCESS_TOKEN')?.trim();
    if (!token)
      throw commercialError(
        'SIGNNOW_NOT_CONFIGURED',
        'Configure signNow API access before signing.',
        'DEPENDENCY_UNAVAILABLE',
      );
    const url = new URL(path, this.origin());
    if (url.origin !== this.origin())
      throw commercialError(
        'SIGNNOW_CONFIG_INVALID',
        'Invalid provider URL.',
        'VALIDATION',
      );
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json, application/pdf',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(
          this.config.get<number>('SIGNNOW_TIMEOUT_MS', 15000),
        ),
        redirect: 'error',
      });
    } catch {
      // A create timeout is an UNKNOWN external outcome; the orchestration must not retry it blindly.
      throw commercialError(
        'SIGNNOW_OUTCOME_UNKNOWN',
        'signNow did not confirm the operation; check its status before retrying.',
        'DEPENDENCY_TIMEOUT',
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429 || response.status >= 500)
        throw commercialError(
          method === 'GET' ? 'SIGNNOW_UNAVAILABLE' : 'SIGNNOW_OUTCOME_UNKNOWN',
          'signNow has not confirmed this operation.',
          'DEPENDENCY_UNAVAILABLE',
        );
      throw commercialError(
        response.status === 401 || response.status === 403
          ? 'SIGNNOW_ACCESS_DENIED'
          : 'SIGNNOW_REQUEST_REJECTED',
        'signNow rejected the request. Check API access and document configuration.',
        'DEPENDENCY_RESPONSE',
      );
    }
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        total += result.value.length;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw commercialError(
            'SIGNNOW_RESPONSE_TOO_LARGE',
            'The signing document exceeds the supported size.',
            'DEPENDENCY_RESPONSE',
          );
        }
        chunks.push(result.value);
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'ApplicationError')
        throw error;
      throw commercialError(
        'SIGNNOW_OUTCOME_UNKNOWN',
        'The provider response was interrupted; verify its status before retrying.',
        'DEPENDENCY_TIMEOUT',
      );
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }

  async json(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const bytes = await this.request(method, path, body);
    if (bytes.length === 0) return null;
    try {
      return JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
    } catch {
      throw commercialError(
        'SIGNNOW_INVALID_RESPONSE',
        'signNow returned an invalid response.',
        'DEPENDENCY_RESPONSE',
      );
    }
  }
}
