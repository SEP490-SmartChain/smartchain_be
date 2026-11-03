import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { N8nManagedSheetProvisioner } from './n8n-managed-sheet-provisioner';
import { managedSheetWorkflow } from './managed-sheet-workflow';
import { sellerSheetFeed } from './seller-sheet-feed.generated';

const connectionId = '00000000-0000-4000-8000-000000000001';
const result = {
  spreadsheetId: 'private_document_identifier_12345',
  sheetId: '123',
  name: 'Orders',
};
const input = {
  connectionId,
  ownerEmail: 'owner@example.test',
  channelKey: 'own-seller-key',
  templateBase64: 'workbook',
};
const config = new ConfigService({
  ORCA_N8N_API_URL: 'http://127.0.0.1:5678/api/v1',
  ORCA_N8N_API_KEY: 'management-key',
  ORCA_N8N_WEBHOOK_URL: 'http://127.0.0.1:5678/webhook',
  ORCA_N8N_GOOGLE_CREDENTIAL_ID: 'google-credential',
  ORCA_N8N_SELLER_WORKFLOW_ID: 'template-id',
  ORCA_SHEETS_INTAKE_URL:
    'http://host.docker.internal:3000/api/v1/ingest/orders/entry',
});
describe('Managed Sheets connector', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });
  it.each([false, true])(
    'binds the new document and refreshes the current mapper (existing feed: %s)',
    async (existing) => {
      const calls: {
        url: string;
        method?: string;
        body: Record<string, unknown> | undefined;
      }[] = [];
      global.fetch = jest
        .fn()
        .mockImplementation(async (url: string, options: RequestInit) => {
          const body =
            typeof options.body === 'string'
              ? (JSON.parse(options.body) as Record<string, unknown>)
              : undefined;
          calls.push({ url, method: options.method, body });
          expect(options.redirect).toBe('error');
          let data: unknown = {};
          if (url.includes('/webhook/')) {
            expect(body).toEqual({
              connectionId: existing
                ? '00000000-0000-4000-8000-000000000002'
                : connectionId,
              ownerEmail: input.ownerEmail,
              templateBase64: input.templateBase64,
            });
            expect(options.headers).not.toHaveProperty('X-N8N-API-KEY');
            data = result;
          } else {
            expect(options.headers).toHaveProperty(
              'X-N8N-API-KEY',
              'management-key',
            );
            if (url.endsWith('/credentials'))
              data = {
                id: body?.['name']?.toString().includes('channel')
                  ? 'seller-credential'
                  : 'setup-credential',
              };
            else if (url.includes('/workflows?'))
              data = {
                data:
                  existing && url.includes('ORCA%20seller%20orders')
                    ? [
                        {
                          id: 'feed-id',
                          name: `ORCA seller orders ${connectionId}`,
                        },
                      ]
                    : [],
              };
            else if (url.endsWith('/workflows') && options.method === 'POST')
              data = {
                id: body?.['name']?.toString().includes('prepare')
                  ? 'setup-id'
                  : 'feed-id',
              };
            else if (url.endsWith('/workflows/template-id'))
              data = {
                nodes: [
                  {
                    id: 'read',
                    parameters: { documentId: 'old-document' },
                    credentials: {
                      googleSheetsOAuth2Api: { id: 'old-google' },
                    },
                  },
                  { id: 'map', parameters: {} },
                  {
                    id: 'ingest',
                    parameters: { url: 'https://old.example.test' },
                    credentials: { httpHeaderAuth: { id: 'old-key' } },
                  },
                ],
                connections: {},
              };
          }
          return new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        });
      const adapter = new N8nManagedSheetProvisioner(config);
      expect(adapter.available()).toBe(true);
      expect(
        await adapter.provision({
          ...input,
          ...(existing
            ? { documentKey: '00000000-0000-4000-8000-000000000002' }
            : {}),
        }),
      ).toEqual(result);
      const feed = calls.find(
        (call) => call.body?.['name'] === `ORCA seller orders ${connectionId}`,
      )?.body;
      expect(feed).toEqual(
        expect.objectContaining({
          nodes: expect.arrayContaining([
            expect.objectContaining({
              id: 'read-ready',
              parameters: expect.objectContaining({
                documentId: {
                  __rl: true,
                  mode: 'id',
                  value: result.spreadsheetId,
                },
                sheetName: { __rl: true, mode: 'id', value: result.sheetId },
              }),
            }),
            expect.objectContaining({
              id: 'ingest',
              credentials: {
                httpHeaderAuth: {
                  id: 'seller-credential',
                  name: 'ORCA seller order channel',
                },
              },
            }),
          ]),
        }),
      );
      expect(feed?.['nodes']).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'map',
            parameters: sellerSheetFeed.nodes.find(
              (node) => node['id'] === 'map',
            )?.['parameters'],
          }),
        ]),
      );
      const switchCalls = calls.filter((call) =>
        call.url.match(/\/feed-id(?:\/(?:deactivate|activate))?$/),
      );
      expect(
        switchCalls.map((call) => [call.method, call.url.split('/').at(-1)]),
      ).toEqual([
        ['POST', 'deactivate'],
        ['PUT', 'feed-id'],
        ['POST', 'activate'],
      ]);
      expect(
        calls.some((call) => call.url.endsWith('/workflows/template-id')),
      ).toBe(false);
      expect(JSON.stringify(feed)).not.toContain('own-seller-key');
      expect(JSON.stringify(feed)).not.toContain('old-key');
      expect(calls.some((call) => call.url.endsWith('/feed-id/activate'))).toBe(
        true,
      );
    },
  );
  it('rejects a malformed connection before sending management credentials', async () => {
    global.fetch = jest.fn();
    await expect(
      new N8nManagedSheetProvisioner(config).provision({
        ...input,
        connectionId: '-'.repeat(36),
      }),
    ).rejects.toThrow('Invalid connection');
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('fails closed for untrusted operator URL configuration', async () => {
    const invalid = new ConfigService({
      ORCA_N8N_GOOGLE_CREDENTIAL_ID: 'google',
    });
    invalid.set('ORCA_N8N_API_URL', 'http://public.example.test/api/v1');
    global.fetch = jest.fn();
    await expect(
      new N8nManagedSheetProvisioner(invalid).provision(input),
    ).rejects.toThrow();
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('defines authenticated setup, private email sharing, stable file lookup and no saved payloads', () => {
    const workflow = managedSheetWorkflow(connectionId, 'google', 'header');
    const nodes = workflow['nodes'] as {
      name: string;
      parameters: Record<string, unknown>;
    }[];
    expect(
      nodes.find((node) => node.name === 'Authorized setup')?.parameters,
    ).toMatchObject({
      authentication: 'headerAuth',
      path: `orca/prepare-sheet/${connectionId}`,
    });
    expect(
      JSON.stringify(nodes.find((node) => node.name === 'Find existing file')),
    ).toContain(connectionId);
    const share = nodes.find((node) => node.name === 'Share with owner');
    expect(share?.parameters['jsonBody']).toContain(
      "type:'user',role:'writer'",
    );
    expect(JSON.stringify(workflow)).not.toContain("type:'anyone'");
    expect(workflow['settings']).toMatchObject({
      executionTimeout: 110,
      saveDataSuccessExecution: 'none',
      saveDataErrorExecution: 'none',
      saveManualExecutions: false,
    });
    for (const node of nodes.filter(
      (entry) => typeof entry.parameters['jsCode'] === 'string',
    )) {
      expect(
        () => new Function('$input', '$', String(node.parameters['jsCode'])),
      ).not.toThrow();
    }
  });
  it('bundles exactly the workflow export generated from the tested mapping functions', () => {
    const workflow = JSON.parse(
      readFileSync(
        resolve(
          __dirname,
          '../../../../../infrastructure/n8n/workflows/orca-wf02-seller-sheet.json',
        ),
        'utf8',
      ),
    ) as Record<string, unknown>;
    expect(sellerSheetFeed).toEqual({
      nodes: workflow['nodes'],
      connections: workflow['connections'],
    });
  });
});
