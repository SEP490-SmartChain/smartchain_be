import 'reflect-metadata';
import { ApplicationError } from '@smartchain/shared';

import { assertSafeWebhookUrl, isBlockedIpAddress } from './webhook-url-guard';

describe('webhook URL SSRF guard', () => {
  const publicLookup = jest
    .fn()
    .mockResolvedValue([{ address: '203.0.113.10', family: 4 }]);

  beforeEach(() => {
    publicLookup.mockReset();
    publicLookup.mockResolvedValue([{ address: '1.1.1.1', family: 4 }]);
  });

  it('accepts https URLs that resolve only to public addresses', async () => {
    await expect(
      assertSafeWebhookUrl('https://erp.example.com/hooks', publicLookup),
    ).resolves.toBeUndefined();
    expect(publicLookup).toHaveBeenCalledWith('erp.example.com', { all: true });
  });

  it('rejects non-https URLs', async () => {
    await expect(
      assertSafeWebhookUrl('http://erp.example.com/hooks', publicLookup),
    ).rejects.toMatchObject({
      code: 'WEBHOOK.HTTPS_REQUIRED',
    } satisfies Partial<ApplicationError>);
  });

  it('rejects literal private IPv4 without DNS', async () => {
    await expect(
      assertSafeWebhookUrl('https://127.0.0.1/hooks', publicLookup),
    ).rejects.toMatchObject({ code: 'WEBHOOK.PRIVATE_ADDRESS' });
    expect(publicLookup).not.toHaveBeenCalled();
  });

  it('rejects literal private IPv6 without DNS', async () => {
    await expect(
      assertSafeWebhookUrl('https://[::1]/hooks', publicLookup),
    ).rejects.toMatchObject({ code: 'WEBHOOK.PRIVATE_ADDRESS' });
  });

  it('rejects hostnames that resolve to a private IPv4', async () => {
    publicLookup.mockResolvedValue([{ address: '10.1.2.3', family: 4 }]);
    await expect(
      assertSafeWebhookUrl('https://internal.example.com/hooks', publicLookup),
    ).rejects.toMatchObject({ code: 'WEBHOOK.PRIVATE_ADDRESS' });
  });

  it('rejects hostnames that resolve to any private IPv6 among records', async () => {
    publicLookup.mockResolvedValue([
      { address: '1.1.1.1', family: 4 },
      { address: 'fd12:3456:789a::1', family: 6 },
    ]);
    await expect(
      assertSafeWebhookUrl('https://dual.example.com/hooks', publicLookup),
    ).rejects.toMatchObject({ code: 'WEBHOOK.PRIVATE_ADDRESS' });
  });

  it('rejects IPv4-mapped loopback', () => {
    expect(isBlockedIpAddress('::ffff:127.0.0.1')).toBe(true);
  });

  it('rejects cloud metadata hostname', async () => {
    await expect(
      assertSafeWebhookUrl(
        'https://metadata.google.internal/computeMetadata/v1/',
        publicLookup,
      ),
    ).rejects.toMatchObject({ code: 'WEBHOOK.PRIVATE_ADDRESS' });
    expect(publicLookup).not.toHaveBeenCalled();
  });

  it('rejects link-local metadata IPv4', async () => {
    await expect(
      assertSafeWebhookUrl(
        'https://169.254.169.254/latest/meta-data/',
        publicLookup,
      ),
    ).rejects.toMatchObject({ code: 'WEBHOOK.PRIVATE_ADDRESS' });
  });

  it('rejects DNS resolution failure', async () => {
    publicLookup.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(
      assertSafeWebhookUrl('https://missing.example.com/hooks', publicLookup),
    ).rejects.toMatchObject({ code: 'WEBHOOK.DNS_FAILED' });
  });
});
