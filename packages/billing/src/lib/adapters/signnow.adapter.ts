import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { commercialError } from '../domain/commercial.errors';
import {
  SignNowPort,
  type SigningDocument,
  type SigningHistoryEvent,
} from '../ports/signnow.port';
import { SignNowHttpClient } from './signnow-http.client';
import {
  array,
  invalid,
  providerId,
  record,
  signerEmail,
  string,
} from './signnow-validation';
import { referenceTemplateFields } from './orca-template-layout';

function documentFields(
  document: Record<string, unknown>,
): Record<string, unknown>[] {
  return array(document['fields']).map(record);
}

function fieldAttributes(
  field: Record<string, unknown>,
): Record<string, unknown> {
  return record(field['json_attributes']);
}

function fieldNumber(
  attributes: Record<string, unknown>,
  name: string,
): number {
  const value = attributes[name];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    invalid();
  return value;
}

@Injectable()
export class SignNowAdapter extends SignNowPort {
  constructor(
    private readonly http: SignNowHttpClient,
    private readonly config: ConfigService,
  ) {
    super();
  }
  override isConfigured(): boolean {
    return this.http.isConfigured();
  }
  override environment(): string {
    return this.http.environment();
  }

  override async getDocument(
    documentId: string,
    roleName: string,
  ): Promise<SigningDocument> {
    const document = record(
      await this.http.json('GET', `/document/${providerId(documentId)}`),
    );
    if (providerId(document['id']) !== documentId) invalid();
    const roles = array(document['roles']).map(record);
    const role = roles[0];
    // User-selected standard template has exactly one Seller Owner signer.
    if (roles.length !== 1 || !role || role['name'] !== roleName) {
      throw commercialError(
        'SIGNNOW_TEMPLATE_INVALID',
        'Use the approved one-signer template and role.',
        'BUSINESS_RULE',
      );
    }
    const roleId = providerId(role['unique_id']);
    const fields = documentFields(document);
    const signatureIds = fields
      .filter(
        (field) =>
          field['type'] === 'signature' &&
          field['role_id'] === roleId &&
          fieldAttributes(field)['required'] === true,
      )
      .map((field) => providerId(field['id']));
    const invites = array(document['field_invites'] ?? []).map((value) => {
      const invite = record(value);
      return {
        id: providerId(invite['id']),
        email: signerEmail(invite['email']),
        roleId: providerId(invite['role_id']),
        status: string(invite['status']),
      };
    });
    const pageCount = Number(document['page_count']);
    if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 100)
      invalid();
    const texts = Object.fromEntries(
      fields
        .filter((field) => field['type'] === 'text')
        .map((field) => {
          const attributes = fieldAttributes(field);
          return [
            string(attributes['name']),
            {
              value:
                typeof attributes['prefilled_text'] === 'string'
                  ? attributes['prefilled_text']
                  : '',
              locked: attributes['lock_to_sign_prefill'] === true,
            },
          ];
        }),
    );
    return {
      id: documentId,
      name: string(document['document_name']),
      originDocumentId:
        document['origin_document_id'] == null
          ? null
          : providerId(document['origin_document_id']),
      ownerEmail: string(document['owner']),
      pageCount,
      texts,
      roleId,
      roleName,
      requiredSignatureFieldIds: signatureIds,
      fieldNames: fields.map((field) => string(fieldAttributes(field)['name'])),
      invites,
    };
  }

  override async copyTemplate(
    templateId: string,
    name: string,
  ): Promise<string> {
    const response = record(
      await this.http.json('POST', `/template/${providerId(templateId)}/copy`, {
        document_name: name,
      }),
    );
    return providerId(response['id']);
  }

  override async prefill(
    documentId: string,
    values: Readonly<Record<string, string>>,
    mode: string,
    roleName: string,
  ): Promise<void> {
    const document = record(
      await this.http.json('GET', `/document/${providerId(documentId)}`),
    );
    if (mode === 'ORCA_REFERENCE_16_V1') {
      const prepared = referenceTemplateFields(
        values,
        roleName,
        Number(document['page_count']),
      );
      await this.http.json('PUT', `/document/${documentId}`, {
        fields: prepared,
      });
      return;
    }
    const fields = documentFields(document);
    for (const name of Object.keys(values)) {
      if (
        !fields.some(
          (field) =>
            field['type'] === 'text' && fieldAttributes(field)['name'] === name,
        )
      ) {
        throw commercialError(
          'SIGNNOW_TEMPLATE_FIELDS_MISSING',
          'The template is missing a required frozen commercial field.',
          'BUSINESS_RULE',
        );
      }
    }
    const editedFields = fields.map((field) => {
      const attributes = fieldAttributes(field);
      const name = string(attributes['name']);
      const type = string(field['type']);
      if (!['text', 'signature', 'initials'].includes(type)) {
        throw commercialError(
          'SIGNNOW_TEMPLATE_INVALID',
          'The commercial template contains unsupported editable fields.',
          'BUSINESS_RULE',
        );
      }
      const prefilledText = Object.hasOwn(values, name)
        ? values[name]
        : undefined;
      if (type === 'text' && prefilledText === undefined) {
        throw commercialError(
          'SIGNNOW_TEMPLATE_INVALID',
          'Every commercial text field needs a server-side snapshot mapping.',
          'BUSINESS_RULE',
        );
      }
      return {
        type,
        name,
        role: string(field['role']),
        required: attributes['required'] === true,
        page_number: fieldNumber(attributes, 'page_number'),
        x: fieldNumber(attributes, 'x'),
        y: fieldNumber(attributes, 'y'),
        width: fieldNumber(attributes, 'width'),
        height: fieldNumber(attributes, 'height'),
        ...(prefilledText === undefined
          ? {}
          : { prefilled_text: prefilledText, lock_to_sign_prefill: true }),
      };
    });
    await this.http.json('PUT', `/document/${documentId}`, {
      fields: editedFields,
    });
  }

  override async createInvite(
    documentId: string,
    roleId: string,
    signerEmail: string,
  ): Promise<string> {
    const redirectOrigin = new URL(
      this.config.getOrThrow<string>('AUTH_WEB_ORIGIN'),
    );
    const redirectUri = new URL(
      '/settings/contract?signing=returned',
      redirectOrigin,
    ).href;
    const response = record(
      await this.http.json(
        'POST',
        `/v2/documents/${providerId(documentId)}/embedded-invites`,
        {
          invites: [
            {
              email: signerEmail,
              role_id: providerId(roleId),
              order: 1,
              auth_method: 'password',
              delivery_type: 'link',
              redirect_uri: redirectUri,
              close_redirect_uri: redirectUri,
              decline_redirect_uri: redirectUri,
              redirect_target: 'self',
              language: 'en',
            },
          ],
        },
      ),
    );
    const invites = array(response['data']).map(record);
    const invite = invites[0];
    if (
      invites.length !== 1 ||
      !invite ||
      invite['email'] !== signerEmail ||
      invite['role_id'] !== roleId
    )
      invalid();
    return providerId(invite['id']);
  }

  override async signingLink(
    documentId: string,
    inviteId: string,
  ): Promise<string> {
    const response = record(
      await this.http.json(
        'POST',
        `/v2/documents/${providerId(documentId)}/embedded-invites/${providerId(inviteId)}/link`,
        {
          auth_method: 'password',
          link_expiration: 15,
          session_expiration: 15,
        },
      ),
    );
    const url = new URL(string(record(response['data'])['link']));
    if (
      url.protocol !== 'https:' ||
      !['signnow.com', 'app.signnow.com', 'app-eval.signnow.com'].includes(
        url.hostname,
      ) ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443')
    )
      invalid();
    return url.href;
  }

  override async download(
    documentId: string,
    withHistory: boolean,
    original = false,
  ): Promise<Uint8Array> {
    if (original && withHistory) invalid();
    // Original bytes are stable; collapsed downloads are rendered afresh on each request.
    const suffix = original
      ? ''
      : withHistory
        ? '/collapsed?with_history=1'
        : '?type=collapsed';
    const bytes = await this.http.request(
      'GET',
      `/document/${providerId(documentId)}/download${suffix}`,
    );
    if (Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-')
      invalid();
    return bytes;
  }

  override async history(
    documentId: string,
  ): Promise<readonly SigningHistoryEvent[]> {
    const response = await this.http.json(
      'GET',
      `/document/${providerId(documentId)}/historyfull`,
    );
    const events = array(
      Array.isArray(response) ? response : record(response)['document_history'],
    );
    return events.map((value) => {
      const event = record(value);
      const created = Number(event['created']);
      if (
        !Number.isSafeInteger(created) ||
        created <= 0 ||
        event['document_id'] !== documentId
      )
        invalid();
      // json_attributes can include authentication_code; deliberately exclude it.
      return {
        id: providerId(event['unique_id']),
        documentId,
        event: string(event['event']),
        created,
        email:
          typeof event['email'] === 'string'
            ? signerEmail(event['email'])
            : null,
        ip:
          typeof event['ip_address'] === 'string' ? event['ip_address'] : null,
        fieldId:
          typeof event['field_id'] === 'string' ? event['field_id'] : null,
      };
    });
  }
}
