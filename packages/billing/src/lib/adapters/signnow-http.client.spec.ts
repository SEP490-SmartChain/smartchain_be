import { ConfigService } from '@nestjs/config';

import { SignNowHttpClient } from './signnow-http.client';

const syntheticToken = 'synthetic-provider-token-do-not-log';
const route = '/document/' + 'a'.repeat(40);

function testConfig(values: Record<string, unknown> = {}): ConfigService {
  return new ConfigService({
    SIGNNOW_API_BASE_URL: 'https://api-eval.signnow.com',
    SIGNNOW_ACCESS_TOKEN: '',
    SIGNNOW_TIMEOUT_MS: 1000,
    ...values,
  });
}

describe('SignNowHttpClient safe transport boundaries', () => {
  let fetchSpy: jest.SpiedFunction<typeof fetch>;
  let client: SignNowHttpClient;
  beforeEach(() => {
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected provider request in unit test'));
    client = new SignNowHttpClient(
      testConfig({
        SIGNNOW_API_BASE_URL: 'https://api-eval.signnow.com',
        SIGNNOW_ACCESS_TOKEN: syntheticToken,
        SIGNNOW_TIMEOUT_MS: 1000,
      }),
    );
  });
  afterEach(() => jest.restoreAllMocks());
  it('uses server credentials and blocks redirects while returning only parsed data', async () => {
    fetchSpy.mockResolvedValue(Response.json({ id: 'a'.repeat(40) }));
    await expect(client.json('GET', route)).resolves.toEqual({
      id: 'a'.repeat(40),
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      new URL('https://api-eval.signnow.com' + route),
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
        headers: expect.objectContaining({
          Authorization: 'Bearer ' + syntheticToken,
        }),
      }),
    );
  });
  it('does not call the provider when credentials are absent', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      SIGNNOW_ACCESS_TOKEN: syntheticToken,
    });
    client = new SignNowHttpClient(testConfig());
    await expect(client.request('GET', route)).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_NOT_CONFIGURED',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it.each([
    'http://api-eval.signnow.com',
    'https://attacker.example.test',
    'https://api.signnow.com.attacker.test',
  ])('denies unapproved API origin %s', async (origin) => {
    client = new SignNowHttpClient(
      testConfig({
        SIGNNOW_API_BASE_URL: origin,
        SIGNNOW_ACCESS_TOKEN: syntheticToken,
      }),
    );
    await expect(client.request('GET', route)).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_CONFIG_INVALID',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('rejects an absolute foreign request even with an approved configured origin', async () => {
    await expect(
      client.request('GET', 'https://attacker.example.test/document'),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_CONFIG_INVALID' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it.each([401, 403])(
    'sanitizes denied response %s without leaking its body',
    async (status) => {
      fetchSpy.mockResolvedValue(
        new Response('provider-body-' + syntheticToken, { status }),
      );
      await expect(client.json('GET', route)).rejects.toMatchObject({
        code: 'COMMERCIAL.SIGNNOW_ACCESS_DENIED',
      });
    },
  );
  it.each([
    ['GET', 'SIGNNOW_UNAVAILABLE'],
    ['POST', 'SIGNNOW_OUTCOME_UNKNOWN'],
    ['PUT', 'SIGNNOW_OUTCOME_UNKNOWN'],
  ] as const)(
    'preserves uncertain mutation outcomes for %s',
    async (method, code) => {
      fetchSpy.mockResolvedValue(
        new Response('secret upstream payload', { status: 503 }),
      );
      await expect(
        client.json(method, route, { document_name: 'Synthetic copy' }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.' + code });
    },
  );
  it.each([
    ['GET', 'SIGNNOW_UNAVAILABLE'],
    ['POST', 'SIGNNOW_OUTCOME_UNKNOWN'],
    ['PUT', 'SIGNNOW_OUTCOME_UNKNOWN'],
  ] as const)(
    'handles provider rate limiting safely for %s',
    async (method, code) => {
      fetchSpy.mockResolvedValue(
        new Response('Synthetic quota exceeded', {
          status: 429,
          headers: { 'Retry-After': '60' },
        }),
      );
      await expect(
        client.json(method, route, method === 'GET' ? undefined : {}),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.' + code,
        category: 'DEPENDENCY_UNAVAILABLE',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    },
  );
  it('does not return a network error containing a credential or cause', async () => {
    fetchSpy.mockRejectedValue(new Error('network ' + syntheticToken));
    try {
      await client.json('POST', route, {});
      throw new Error('Expected failure');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'COMMERCIAL.SIGNNOW_OUTCOME_UNKNOWN',
      });
      expect(String(error)).not.toContain(syntheticToken);
      expect(JSON.stringify(error)).not.toContain(syntheticToken);
    }
  });
  it('rejects malformed successful JSON rather than treating it as provider completion', async () => {
    fetchSpy.mockResolvedValue(new Response('not-json'));
    await expect(client.json('GET', route)).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE',
    });
  });
  it('bounds streamed PDF responses before retaining an oversized document', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(20 * 1024 * 1024 + 1));
        controller.close();
      },
    });
    fetchSpy.mockResolvedValue(new Response(body));
    await expect(client.request('GET', route)).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_RESPONSE_TOO_LARGE',
    });
  });
  it('keeps an interrupted successful stream in an uncertain state', async () => {
    fetchSpy.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error('Synthetic reset'));
          },
        }),
      ),
    );
    await expect(client.request('GET', route)).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_OUTCOME_UNKNOWN',
    });
  });
});
