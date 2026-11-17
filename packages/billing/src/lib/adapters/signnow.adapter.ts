import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { commercialError } from '../domain/commercial.errors';
import {
  ORCA_ADMIN_SIGNING_ROLE,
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

  override adminSignerEmail(): string | undefined {
    return (
      this.config
        .get<string>('SIGNNOW_ADMIN_SIGNER_EMAIL')
        ?.trim()
        .toLowerCase() || undefined
    );
  }

  override async getDocument(
    documentId: string,
    roleName: string,
    requiresAdmin = false,
    staticTemplateId?: string,
  ): Promise<SigningDocument> {
    const document = record(
      await this.http.json('GET', `/document/${providerId(documentId)}`),
    );
    if (providerId(document['id']) !== documentId) invalid();
    const roles = array(document['roles']).map(record);
    const role = roles.find((item) => item['name'] === roleName);
    const adminRole = requiresAdmin
      ? roles.find((item) => item['name'] === ORCA_ADMIN_SIGNING_ROLE)
      : undefined;
    if (
      roles.length !== (requiresAdmin ? 2 : 1) ||
      !role ||
      (requiresAdmin && (!adminRole || adminRole === role))
    ) {
      throw commercialError(
        'SIGNNOW_TEMPLATE_INVALID',
        'Use the approved template with the required signing roles.',
        'BUSINESS_RULE',
      );
    }
    const roleId = providerId(role['unique_id']);
    const adminRoleId = adminRole
      ? providerId(adminRole['unique_id'])
      : undefined;
    if (adminRoleId === roleId) invalid();
    const pageCount = Number(document['page_count']);
    if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 100)
      invalid();
    const fields = documentFields(document);
    const names = new Set<string>();
    const ids = new Set<string>();
    for (const field of fields) {
      const attributes = fieldAttributes(field);
      const name = string(attributes['name']);
      const id = providerId(field['id']);
      const page = fieldNumber(attributes, 'page_number');
      if (
        names.has(name) ||
        ids.has(id) ||
        !(
          (field['role_id'] === roleId && field['role'] === roleName) ||
          (adminRoleId &&
            field['role_id'] === adminRoleId &&
            field['role'] === ORCA_ADMIN_SIGNING_ROLE &&
            field['type'] === 'signature' &&
            attributes['required'] === true)
        ) ||
        !Number.isInteger(page) ||
        page >= pageCount ||
        fieldNumber(attributes, 'width') === 0 ||
        fieldNumber(attributes, 'height') === 0
      )
        invalid();
      fieldNumber(attributes, 'x');
      fieldNumber(attributes, 'y');
      names.add(name);
      ids.add(id);
    }
    const signatureIds = fields
      .filter(
        (field) =>
          field['type'] === 'signature' &&
          field['role_id'] === roleId &&
          fieldAttributes(field)['required'] === true,
      )
      // Filled fields expose a separate field_id referenced by historyfull events.
      // Keep the template id fallback only when the provider has not assigned one.
      .map((field) => providerId(field['field_id'] ?? field['id']));
    if (new Set(signatureIds).size !== signatureIds.length) invalid();
    const adminSignatureIds = adminRoleId
      ? fields
          .filter((field) => field['role_id'] === adminRoleId)
          .map((field) => providerId(field['field_id'] ?? field['id']))
      : [];
    if (
      requiresAdmin &&
      (signatureIds.length === 0 ||
        adminSignatureIds.length === 0 ||
        new Set([...signatureIds, ...adminSignatureIds]).size !==
          signatureIds.length + adminSignatureIds.length)
    )
      invalid();
    const invites = array(document['field_invites'] ?? []).map((value) => {
      const invite = record(value);
      return {
        id: providerId(invite['id']),
        email: signerEmail(invite['email']),
        roleId: providerId(invite['role_id']),
        status: string(invite['status']),
      };
    });
    const renderedElements = array(document['texts'] ?? []).map(record);
    let textFields = fields.filter((field) => field['type'] === 'text');
    if (staticTemplateId) {
      if (
        fields.some(
          (field) => !['signature', 'initials'].includes(string(field['type'])),
        )
      )
        invalid();
      const template = record(
        await this.http.json(
          'GET',
          '/document/' + providerId(staticTemplateId),
        ),
      );
      if (
        providerId(template['id']) !== staticTemplateId ||
        Number(template['page_count']) !== pageCount
      )
        invalid();
      textFields = documentFields(template).filter(
        (field) => field['type'] === 'text',
      );
    }
    if (new Set(invites.map((invite) => invite.id)).size !== invites.length)
      invalid();
    const texts = Object.fromEntries(
      textFields.map((field) => {
        const attributes = fieldAttributes(field);
        if (staticTemplateId) {
          const matches = renderedElements.filter((element) =>
            ['page_number', 'x', 'y'].every(
              (key) => Number(element[key]) === Number(attributes[key]),
            ),
          );
          if (matches.length !== 1) invalid();
          const value = string(matches[0]?.['data']);
          return [
            string(attributes['name']),
            { value, locked: true, renderedValue: value },
          ];
        }
        return [
          string(attributes['name']),
          {
            value:
              typeof attributes['prefilled_text'] === 'string'
                ? attributes['prefilled_text']
                : '',
            locked: attributes['lock_to_sign_prefill'] === true,
            ...(() => {
              const matches = renderedElements.filter(
                (element) =>
                  Number(element['page_number']) ===
                    attributes['page_number'] &&
                  Number(element['x']) === attributes['x'] &&
                  Number(element['y']) === attributes['y'],
              );
              if (matches.length === 0) return {};
              const value = string(matches[0]?.['data']);
              if (matches.some((element) => element['data'] !== value))
                invalid();
              return { renderedValue: value };
            })(),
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
      ...(adminRoleId
        ? {
            adminRole: {
              id: adminRoleId,
              requiredSignatureFieldIds: adminSignatureIds,
            },
          }
        : {}),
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
    requiresAdmin = false,
    useStaticText = false,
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
      await this.putPreparedFields(
        documentId,
        prepared,
        document,
        roleName,
        requiresAdmin,
      );
      return;
    }
    const fields = documentFields(document);
    if (useStaticText && fields.every((field) => field['type'] !== 'text'))
      return;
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
          : {
              prefilled_text: prefilledText,
              lock_to_sign_prefill: true,
              size: 10,
              font: 'Arial',
            }),
      };
    });
    await this.putPreparedFields(
      documentId,
      editedFields,
      document,
      roleName,
      requiresAdmin,
      useStaticText,
    );
  }

  private async putPreparedFields(
    documentId: string,
    fields: Record<string, unknown>[],
    document: Record<string, unknown>,
    roleName: string,
    requiresAdmin: boolean,
    useStaticText = false,
  ): Promise<void> {
    const texts = fields
      .filter((field) => field['type'] === 'text')
      .map((field) => ({
        page_number: field['page_number'],
        x: field['x'],
        y: field['y'],
        size: 10,
        font: 'Arial',
        line_height: 12,
        data: field['prefilled_text'],
      }));
    const existing = array(document['texts'] ?? []).map(record);
    // A lost successful PUT can be retried without appending duplicate sender elements.
    const rendered = texts.map((text) =>
      existing.filter(
        (element) =>
          Number(element['page_number']) === text.page_number &&
          Number(element['x']) === text.x &&
          Number(element['y']) === text.y,
      ),
    );
    if (rendered.some((matches) => matches.length > 0)) {
      const prepared = await this.getDocument(
        documentId,
        roleName,
        requiresAdmin,
      );
      if (
        texts.every(
          (text, index) =>
            rendered[index]?.length === 1 &&
            rendered[index]?.[0]?.['data'] === text.data,
        ) &&
        fields
          .filter((field) => field['type'] === 'text')
          .every((field) => {
            const text = prepared.texts[string(field['name'])];
            return (
              text?.locked &&
              text.value === field['prefilled_text'] &&
              text.renderedValue === field['prefilled_text']
            );
          })
      )
        return;
      throw commercialError(
        'SIGNNOW_SNAPSHOT_MISMATCH',
        'Existing rendered commercial terms require reconciliation.',
      );
    }
    // signNow collapsed downloads do not include unfulfilled prefilled fields.
    // Sender text makes the same frozen values visible in the pre-sign PDF.
    await this.http.json('PUT', `/document/${documentId}`, {
      fields: useStaticText
        ? fields.filter((field) => field['type'] !== 'text')
        : fields,
      texts,
    });
  }

  override async createInvite(
    documentId: string,
    roleId: string,
    signerEmail: string,
    admin?: { roleId: string; email: string },
  ): Promise<string> {
    const redirectOrigin = new URL(
      this.config.getOrThrow<string>('AUTH_WEB_ORIGIN'),
    );
    const redirectUri = new URL(
      '/settings/contract?signing=returned',
      redirectOrigin,
    ).href;
    const recipients = [
      { email: signerEmail, roleId, redirectUri },
      ...(admin
        ? [
            {
              ...admin,
              redirectUri: new URL('/admin/tenants', redirectOrigin).href,
            },
          ]
        : []),
    ];
    const response = record(
      await this.http.json(
        'POST',
        `/v2/documents/${providerId(documentId)}/embedded-invites`,
        {
          invites: recipients.map((recipient) => ({
            email: recipient.email,
            role_id: providerId(recipient.roleId),
            order: 1,
            auth_method: 'password',
            delivery_type: 'link',
            redirect_uri: recipient.redirectUri,
            close_redirect_uri: recipient.redirectUri,
            decline_redirect_uri: recipient.redirectUri,
            redirect_target: 'self',
            language: 'en',
          })),
        },
      ),
    );
    const invites = array(response['data']).map(record);
    const invite = invites.find((item) => item['role_id'] === roleId);
    if (
      !invite ||
      invites.length !== recipients.length ||
      !recipients.every((recipient) =>
        invites.some(
          (item) =>
            item['role_id'] === recipient.roleId &&
            item['email'] === recipient.email,
        ),
      ) ||
      new Set(invites.map((item) => providerId(item['id']))).size !==
        invites.length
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
