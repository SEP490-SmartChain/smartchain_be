import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  ManagedSheetProvisioner,
  type ManagedSheetRequest,
  type ManagedSheetResult,
} from '../ports/managed-sheet-provisioner';
import { managedSheetWorkflow } from './managed-sheet-workflow';
import { sellerSheetFeed } from './seller-sheet-feed.generated';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid connector response');
  return value as Record<string, unknown>;
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/.test(value))
    throw new Error('Invalid connector identifier');
  return value;
}
function trustedUrl(raw: string): URL {
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        [
          'localhost',
          '127.0.0.1',
          'host.docker.internal',
          'n8n',
          'api',
        ].includes(url.hostname))
    )
  )
    throw new Error('Invalid connector URL');
  return url;
}

@Injectable()
export class N8nManagedSheetProvisioner extends ManagedSheetProvisioner {
  constructor(private readonly config: ConfigService) {
    super();
  }
  available(): boolean {
    return [
      'ORCA_N8N_API_URL',
      'ORCA_N8N_API_KEY',
      'ORCA_N8N_WEBHOOK_URL',
      'ORCA_N8N_GOOGLE_CREDENTIAL_ID',
      'ORCA_SHEETS_INTAKE_URL',
    ].every((name) => !!this.config.get<string>(name));
  }
  private async api(
    path: string,
    method = 'GET',
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const base = trustedUrl(this.config.getOrThrow<string>('ORCA_N8N_API_URL'));
    const response = await fetch(`${base.href.replace(/\/$/, '')}${path}`, {
      method,
      redirect: 'error',
      headers: {
        'X-N8N-API-KEY': this.config.getOrThrow<string>('ORCA_N8N_API_KEY'),
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Connector operation was not confirmed');
    return record(await response.json());
  }
  private async workflow(
    name: string,
    body: Record<string, unknown>,
  ): Promise<string> {
    const matches = await this.api(
      `/workflows?name=${encodeURIComponent(name)}&limit=100`,
    );
    if (!Array.isArray(matches['data']))
      throw new Error('Invalid workflow listing');
    const existing = matches['data']
      .map(record)
      .filter((entry) => entry['name'] === name);
    if (existing.length > 1) throw new Error('Ambiguous managed workflow');
    const found = existing[0];
    if (found) return identifier(found['id']);
    return identifier((await this.api('/workflows', 'POST', body))['id']);
  }
  async provision(input: ManagedSheetRequest): Promise<ManagedSheetResult> {
    const documentKey = input.documentKey ?? input.connectionId;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        input.connectionId,
      ) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        documentKey,
      )
    )
      throw new Error('Invalid connection');
    const googleId = identifier(
      this.config.getOrThrow<string>('ORCA_N8N_GOOGLE_CREDENTIAL_ID'),
    );
    const token = randomBytes(32).toString('hex');
    const webhookCredential = await this.api('/credentials', 'POST', {
      name: `ORCA sheet setup ${input.connectionId}`,
      type: 'httpHeaderAuth',
      data: { name: 'X-Orca-Setup', value: token },
    });
    const setupBody = managedSheetWorkflow(
      documentKey,
      googleId,
      identifier(webhookCredential['id']),
    );
    const setupId = await this.workflow(String(setupBody['name']), setupBody);
    // Preparation retries reuse the generation identity without modifying the old workbook.
    await this.api(`/workflows/${setupId}/deactivate`, 'POST');
    await this.api(`/workflows/${setupId}`, 'PUT', setupBody);
    await this.api(`/workflows/${setupId}/activate`, 'POST');
    const hook = trustedUrl(
      this.config.getOrThrow<string>('ORCA_N8N_WEBHOOK_URL'),
    );
    const response = await fetch(
      `${hook.href.replace(/\/$/, '')}/orca/prepare-sheet/${documentKey}`,
      {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-Orca-Setup': token },
        body: JSON.stringify({
          connectionId: documentKey,
          ownerEmail: input.ownerEmail,
          templateBase64: input.templateBase64,
        }),
        signal: AbortSignal.timeout(120000),
      },
    );
    if (!response.ok) throw new Error('Google sheet was not confirmed');
    const result = record(await response.json());
    const spreadsheetId = identifier(result['spreadsheetId']);
    if (
      spreadsheetId.length < 20 ||
      typeof result['sheetId'] !== 'string' ||
      !/^\d{1,12}$/.test(result['sheetId']) ||
      typeof result['name'] !== 'string' ||
      !result['name'] ||
      result['name'].length > 150
    )
      throw new Error('Invalid sheet result');
    const sellerCredential = await this.api('/credentials', 'POST', {
      name: `ORCA sheet channel ${input.connectionId}`,
      type: 'httpHeaderAuth',
      data: { name: 'X-Api-Key', value: input.channelKey },
    });
    const template = sellerSheetFeed;
    const intake = trustedUrl(
      this.config.getOrThrow<string>('ORCA_SHEETS_INTAKE_URL'),
    ).href;
    const nodes = template['nodes'].map((value: unknown) => {
      const node = record(value);
      const parameters = record(node['parameters']);
      if (parameters['documentId'])
        return {
          ...node,
          parameters: {
            ...parameters,
            documentId: { __rl: true, mode: 'id', value: spreadsheetId },
            sheetName: { __rl: true, mode: 'id', value: result['sheetId'] },
          },
          credentials: {
            googleSheetsOAuth2Api: {
              id: googleId,
              name: 'ORCA managed Google',
            },
          },
        };
      if (node['id'] === 'ingest')
        return {
          ...node,
          parameters: { ...parameters, url: intake },
          credentials: {
            httpHeaderAuth: {
              id: identifier(sellerCredential['id']),
              name: 'ORCA seller order channel',
            },
          },
        };
      return node;
    });
    if (
      !nodes.some((node) => node['id'] === 'ingest') ||
      !nodes.some((node) => node['id'] === 'map')
    )
      throw new Error('Use the grouped seller workflow template');
    const name = `ORCA seller orders ${input.connectionId}`;
    const feedBody = {
      name,
      nodes,
      connections: template['connections'],
      settings: {
        executionOrder: 'v1',
        saveDataSuccessExecution: 'none',
        saveDataErrorExecution: 'none',
        saveManualExecutions: false,
        saveExecutionProgress: false,
      },
    };
    const feedId = await this.workflow(name, feedBody);
    // Switch the stable feed only after the fresh private workbook is confirmed.
    // Reapply on retries, including retries after an unknown activation outcome.
    await this.api(`/workflows/${feedId}/deactivate`, 'POST');
    await this.api(`/workflows/${feedId}`, 'PUT', feedBody);
    await this.api(`/workflows/${feedId}/activate`, 'POST');
    // Cleanup cannot turn a confirmed active seller feed into a failed setup.
    await this.api(`/workflows/${setupId}/deactivate`, 'POST').catch(
      () => undefined,
    );
    return { spreadsheetId, sheetId: result['sheetId'], name: result['name'] };
  }
}
