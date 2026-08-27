import { randomUUID } from 'node:crypto';

export interface HttpRequestContext {
  id?: string;
  method: string;
  originalUrl?: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
}

export function getRequestId(request: HttpRequestContext): string {
  if (request.id) {
    return request.id;
  }

  const header = request.headers['x-request-id'];
  if (typeof header === 'string' && header.length > 0) {
    return header;
  }

  return randomUUID();
}

export function getRequestPath(request: HttpRequestContext): string {
  return request.originalUrl ?? request.url;
}
