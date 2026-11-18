import { randomUUID } from 'node:crypto';

export interface HttpRequestContext {
  id?: unknown;
  method: string;
  originalUrl?: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
}

export function getRequestId(request: HttpRequestContext): string {
  if (typeof request.id === 'string' && request.id.length > 0) {
    return request.id;
  }
  if (typeof request.id === 'number') {
    const stringId = String(request.id);
    request.id = stringId;
    return stringId;
  }

  const header = request.headers['x-request-id'];
  const rawId = Array.isArray(header) ? header[0] : header;
  const isValid =
    typeof rawId === 'string' &&
    rawId.length >= 1 &&
    rawId.length <= 128 &&
    !/[\r\n]/.test(rawId);

  const requestId = isValid ? rawId : randomUUID();
  request.id = requestId;
  return requestId;
}

export function getRequestPath(request: HttpRequestContext): string {
  const path = request.originalUrl ?? request.url;
  return path.includes('/webhooks/carriers/')
    ? (path.split('?')[0] ?? path)
    : path;
}
