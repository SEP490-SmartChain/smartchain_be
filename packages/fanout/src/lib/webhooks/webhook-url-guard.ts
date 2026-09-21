import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

import { ApplicationError } from '@smartchain/shared';

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<ReadonlyArray<{ address: string; family: number }>>;

const blockedNets = new BlockList();
blockedNets.addSubnet('0.0.0.0', 8, 'ipv4');
blockedNets.addSubnet('10.0.0.0', 8, 'ipv4');
blockedNets.addSubnet('100.64.0.0', 10, 'ipv4');
blockedNets.addSubnet('127.0.0.0', 8, 'ipv4');
blockedNets.addSubnet('169.254.0.0', 16, 'ipv4');
blockedNets.addSubnet('172.16.0.0', 12, 'ipv4');
blockedNets.addSubnet('192.0.0.0', 24, 'ipv4');
blockedNets.addSubnet('192.0.2.0', 24, 'ipv4');
blockedNets.addSubnet('192.168.0.0', 16, 'ipv4');
blockedNets.addSubnet('198.18.0.0', 15, 'ipv4');
blockedNets.addSubnet('198.51.100.0', 24, 'ipv4');
blockedNets.addSubnet('203.0.113.0', 24, 'ipv4');
blockedNets.addSubnet('224.0.0.0', 4, 'ipv4');
blockedNets.addSubnet('240.0.0.0', 4, 'ipv4');
blockedNets.addAddress('255.255.255.255', 'ipv4');
blockedNets.addAddress('::', 'ipv6');
blockedNets.addAddress('::1', 'ipv6');
blockedNets.addSubnet('fc00::', 7, 'ipv6');
blockedNets.addSubnet('fe80::', 10, 'ipv6');
blockedNets.addSubnet('ff00::', 8, 'ipv6');
blockedNets.addSubnet('2001:db8::', 32, 'ipv6');
blockedNets.addSubnet('2002::', 16, 'ipv6');

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata',
  'kubernetes',
  'kubernetes.default',
  'kubernetes.default.svc',
]);

function httpsRequired(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'WEBHOOK.HTTPS_REQUIRED',
    message: 'Webhook URL must use HTTPS protocol',
    messageKey: 'webhook.httpsRequired',
  });
}

function privateAddress(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'WEBHOOK.PRIVATE_ADDRESS',
    message: 'Webhook URL cannot point to private or local addresses',
    messageKey: 'webhook.privateAddress',
  });
}

function invalidUrl(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'WEBHOOK.INVALID_URL',
    message: 'Invalid webhook URL format',
    messageKey: 'webhook.invalidUrl',
  });
}

function dnsFailed(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'WEBHOOK.DNS_FAILED',
    message: 'Webhook URL hostname could not be resolved',
    messageKey: 'webhook.dnsFailed',
  });
}

function canonicalizeAddress(address: string): {
  ip: string;
  type: 'ipv4' | 'ipv6';
} {
  const stripped = normalizeHostname(address);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(stripped);
  if (mapped?.[1]) {
    return { ip: mapped[1], type: 'ipv4' };
  }
  return {
    ip: stripped,
    type: isIP(stripped) === 6 ? 'ipv6' : 'ipv4',
  };
}

function normalizeHostname(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

export function isBlockedIpAddress(address: string): boolean {
  const { ip, type } = canonicalizeAddress(address);
  if (type === 'ipv4' && isIP(ip) !== 4) {
    return true;
  }
  return blockedNets.check(ip, type);
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (BLOCKED_HOSTNAMES.has(host)) {
    return true;
  }
  return (
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa')
  );
}

export async function assertSafeWebhookUrl(
  url: string,
  dnsLookup: DnsLookupFn = lookup,
): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw invalidUrl();
  }

  if (parsed.protocol !== 'https:') {
    throw httpsRequired();
  }

  if (parsed.username || parsed.password) {
    throw privateAddress();
  }

  const hostname = normalizeHostname(parsed.hostname.toLowerCase());
  if (isBlockedHostname(hostname)) {
    throw privateAddress();
  }

  const literalVersion = isIP(hostname);
  if (literalVersion !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw privateAddress();
    }
    return;
  }

  let records: ReadonlyArray<{ address: string; family: number }>;
  try {
    records = await dnsLookup(hostname, { all: true });
  } catch {
    throw dnsFailed();
  }

  if (!records.length) {
    throw dnsFailed();
  }

  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw privateAddress();
    }
  }
}

export function isRedirectStatus(status: number): boolean {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  );
}
