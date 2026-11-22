import { createHash } from 'node:crypto';

/**
 * Derives a stable UUIDv4-shaped operation key from a namespace and a source identity, so a
 * system-initiated sub-step replays the same durable operation on every retry.
 */
export function stableOperationKey(namespace: string, source: string): string {
  const hex = createHash('sha256')
    .update(`${namespace}:${source.toLowerCase()}`)
    .digest('hex');
  const variant = ((parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
