import { ConfigService } from '@nestjs/config';

import { SignNowAdapter } from './signnow.adapter';
import { SignNowHttpClient } from './signnow-http.client';

const documentId = 'a'.repeat(40);
const roleId = 'b'.repeat(40);
const inviteId = 'c'.repeat(40);
const signatureId = 'd'.repeat(40);
const owner = 'sender@example.test';
const signer = 'owner@example.test';

function fixture() {
  return {
    id: documentId,
    document_name: 'Synthetic document',
    origin_document_id: null,
    owner,
    page_count: 16,
    roles: [{ name: 'Role 1', unique_id: roleId }],
    field_invites: [
      { id: inviteId, email: signer, role_id: roleId, status: 'pending' },
    ],
    fields: [
      {
        id: signatureId,
        role_id: roleId,
        role: 'Role 1',
        type: 'signature',
        json_attributes: {
          name: 'signature',
          required: true,
          page_number: 10,
          x: 300,
          y: 300,
          width: 150,
          height: 40,
        },
      },
      {
        id: 'e'.repeat(40),
        role_id: roleId,
        role: 'Role 1',
        type: 'text',
        json_attributes: {
          name: 'monthly_fee_vnd',
          required: true,
          prefilled_text: '4000000',
          lock_to_sign_prefill: true,
          page_number: 10,
          x: 60,
          y: 350,
          width: 200,
          height: 20,
        },
      },
    ],
  };
}

describe('signNow protocol and evidence allowlist', () => {
  let http: { json: jest.Mock; request: jest.Mock };
  let adapter: SignNowAdapter;
  beforeEach(() => {
    http = { json: jest.fn(), request: jest.fn() };
    adapter = new SignNowAdapter(
      http as unknown as SignNowHttpClient,
      new ConfigService({ AUTH_WEB_ORIGIN: 'http://localhost:2324' }),
    );
  });
  it('maps the exact one-signer role and frozen text attributes', async () => {
    http.json.mockResolvedValue(fixture());
    const doc = await adapter.getDocument(documentId, 'Role 1');
    expect(doc.requiredSignatureFieldIds).toEqual([signatureId]);
    expect(doc.texts['monthly_fee_vnd']).toEqual({
      value: '4000000',
      locked: true,
    });
    expect(doc.invites[0]?.status).toBe('pending');
  });
  it('rejects another document, role or unexpected extra signer', async () => {
    http.json.mockResolvedValue({ ...fixture(), id: 'f'.repeat(40) });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE' });
    http.json.mockResolvedValue({
      ...fixture(),
      roles: [{ name: 'Other', unique_id: roleId }],
    });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_TEMPLATE_INVALID' });
    http.json.mockResolvedValue({
      ...fixture(),
      roles: [...fixture().roles, { name: 'Other', unique_id: 'f'.repeat(40) }],
    });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_TEMPLATE_INVALID' });
  });
  it('maps the fulfilled signature field_id used by history rather than the template field id', async () => {
    const auditFieldId = 'f'.repeat(40);
    const doc = fixture();
    http.json.mockResolvedValue({
      ...doc,
      fields: doc.fields.map((field) =>
        field.type === 'signature'
          ? { ...field, field_id: auditFieldId, field_request_id: auditFieldId }
          : field,
      ),
    });
    expect(
      (await adapter.getDocument(documentId, 'Role 1'))
        .requiredSignatureFieldIds,
    ).toEqual([auditFieldId]);
  });
  it('rejects a malformed signature audit field id', async () => {
    const doc = fixture();
    http.json.mockResolvedValue({
      ...doc,
      fields: doc.fields.map((field) =>
        field.type === 'signature' ? { ...field, field_id: 'invalid' } : field,
      ),
    });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE',
    });
  });
  it('rejects required signatures sharing the same audit field id', async () => {
    const doc = fixture();
    const signature = doc.fields[0];
    if (!signature) throw new Error('Synthetic signature is required');
    http.json.mockResolvedValue({
      ...doc,
      fields: [
        { ...signature, field_id: 'f'.repeat(40) },
        {
          ...signature,
          id: '0'.repeat(40),
          field_id: 'f'.repeat(40),
          json_attributes: {
            ...signature.json_attributes,
            name: 'signature_two',
          },
        },
        ...doc.fields.slice(1),
      ],
    });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE',
    });
  });
  it('maps the embedded invite application label to the exact signer email', async () => {
    http.json.mockResolvedValue({
      ...fixture(),
      field_invites: [
        {
          id: inviteId,
          email: `${signer} (Synthetic API Application 1791790604362)`,
          role_id: roleId,
          status: 'pending',
        },
      ],
    });
    const document = await adapter.getDocument(documentId, 'Role 1');
    expect(document.invites).toEqual([
      { id: inviteId, email: signer, roleId, status: 'pending' },
    ]);
  });
  it.each([
    `${signer} (unverified label)`,
    `${signer} attacker@example.test`,
    `${signer} (Synthetic API Application 123)`,
  ])('rejects malformed provider signer labels %s', async (email) => {
    http.json.mockResolvedValue({
      ...fixture(),
      field_invites: [
        { id: inviteId, email, role_id: roleId, status: 'pending' },
      ],
    });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE' });
  });
  it('locks commercial text while preserving the reviewed signature layout', async () => {
    http.json
      .mockResolvedValueOnce(fixture())
      .mockResolvedValueOnce({ id: documentId });
    await adapter.prefill(
      documentId,
      { monthly_fee_vnd: '4000000' },
      'EXISTING_FIELDS',
      'Role 1',
    );
    const body = http.json.mock.calls[1]?.[2] as {
      fields: {
        type: string;
        prefilled_text?: string;
        lock_to_sign_prefill?: boolean;
        page_number: number;
      }[];
    };
    expect(body.fields.find((field) => field.type === 'text')).toMatchObject({
      prefilled_text: '4000000',
      lock_to_sign_prefill: true,
    });
    expect(
      body.fields.find((field) => field.type === 'signature')?.page_number,
    ).toBe(10);
  });
  it.each([
    { page_number: -1 },
    { page_number: 16 },
    { page_number: 1.5 },
    { x: -1 },
    { y: Number.NaN },
    { width: 0 },
    { height: 0 },
  ])(
    'rejects an unusable field layout before preparing a signing copy %j',
    async (changes) => {
      const doc = fixture();
      const field = doc.fields[0];
      if (!field) throw new Error('Synthetic signature field is required');
      field.json_attributes = {
        ...field.json_attributes,
        ...changes,
      };
      http.json.mockResolvedValue(doc);
      await expect(
        adapter.getDocument(documentId, 'Role 1'),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE',
      });
      expect(http.json).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects duplicate commercial names rather than hiding an editable duplicate', async () => {
    const doc = fixture();
    http.json.mockResolvedValue({
      ...doc,
      fields: [
        ...doc.fields,
        {
          ...doc.fields[1],
          id: 'f'.repeat(40),
          json_attributes: {
            ...doc.fields[1]?.json_attributes,
            lock_to_sign_prefill: false,
          },
        },
      ],
    });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE',
    });
  });
  it('rejects a field assigned outside the sole reviewed signer role', async () => {
    const doc = fixture();
    http.json.mockResolvedValue({
      ...doc,
      fields: doc.fields.map((field) => ({
        ...field,
        role_id: 'f'.repeat(40),
      })),
    });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE',
    });
  });
  it('includes the same frozen data in the PDF rendered before signing', async () => {
    http.json
      .mockResolvedValueOnce(fixture())
      .mockResolvedValueOnce({ id: documentId });
    await adapter.prefill(
      documentId,
      { monthly_fee_vnd: '4000000' },
      'EXISTING_FIELDS',
      'Role 1',
    );
    expect(http.json).toHaveBeenLastCalledWith(
      'PUT',
      `/document/${documentId}`,
      expect.objectContaining({
        texts: [
          expect.objectContaining({
            data: '4000000',
            page_number: 10,
            x: 60,
            y: 350,
          }),
        ],
      }),
    );
  });
  it('maps rendered sender data without retaining sender identity', async () => {
    http.json.mockResolvedValue({
      ...fixture(),
      texts: [
        {
          page_number: '10',
          x: '60',
          y: '350',
          data: '4000000',
          email: 'sender@example.test',
        },
      ],
    });
    expect(
      (await adapter.getDocument(documentId, 'Role 1')).texts['monthly_fee_vnd']
        ?.renderedValue,
    ).toBe('4000000');
  });
  it('rejects conflicting rendered data at the same frozen field position', async () => {
    http.json.mockResolvedValue({
      ...fixture(),
      texts: [
        { page_number: 10, x: 60, y: 350, data: '4000000' },
        { page_number: 10, x: 60, y: 350, data: '12000000' },
      ],
    });
    await expect(
      adapter.getDocument(documentId, 'Role 1'),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE' });
  });
  it('reconciles a retry of a successful snapshot PUT without adding duplicate rendered text', async () => {
    const doc = {
      ...fixture(),
      texts: [{ page_number: '10', x: '60', y: '350', data: '4000000' }],
    };
    http.json.mockResolvedValue(doc);
    await adapter.prefill(
      documentId,
      { monthly_fee_vnd: '4000000' },
      'EXISTING_FIELDS',
      'Role 1',
    );
    expect(http.json.mock.calls.every((call) => call[0] === 'GET')).toBe(true);
  });
  it('does not append values to a conflicting existing rendered snapshot', async () => {
    http.json.mockResolvedValue({
      ...fixture(),
      texts: [{ page_number: '10', x: '60', y: '350', data: '12000000' }],
    });
    await expect(
      adapter.prefill(
        documentId,
        { monthly_fee_vnd: '4000000' },
        'EXISTING_FIELDS',
        'Role 1',
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_SNAPSHOT_MISMATCH' });
    expect(http.json.mock.calls.every((call) => call[0] === 'GET')).toBe(true);
  });
  it('uses embedded link delivery and the Owner contract route, without sending email', async () => {
    http.json.mockResolvedValue({
      data: [{ id: inviteId, email: signer, role_id: roleId }],
    });
    await expect(
      adapter.createInvite(documentId, roleId, signer),
    ).resolves.toBe(inviteId);
    expect(http.json).toHaveBeenCalledWith(
      'POST',
      `/v2/documents/${documentId}/embedded-invites`,
      {
        invites: [
          expect.objectContaining({
            email: signer,
            delivery_type: 'link',
            auth_method: 'password',
            redirect_uri:
              'http://localhost:2324/settings/contract?signing=returned',
          }),
        ],
      },
    );
  });
  it('creates one embedded invite per signer in the same step', async () => {
    const admin = { roleId: '1'.repeat(40), email: 'admin@example.test' };
    http.json.mockResolvedValue({
      data: [
        { id: '2'.repeat(40), email: admin.email, role_id: admin.roleId },
        { id: inviteId, email: signer, role_id: roleId },
      ],
    });

    await expect(
      adapter.createInvite(documentId, roleId, signer, admin),
    ).resolves.toBe(inviteId);
    expect(http.json).toHaveBeenCalledWith(
      'POST',
      `/v2/documents/${documentId}/embedded-invites`,
      {
        invites: [
          expect.objectContaining({ email: signer, role_id: roleId, order: 1 }),
          expect.objectContaining({
            email: admin.email,
            role_id: admin.roleId,
            order: 1,
          }),
        ],
      },
    );
  });
  it.each([
    'http://app.signnow.com/a',
    'https://app.signnow.com.attacker.test/a',
    'https://user:password@app.signnow.com/a',
  ])('rejects unsafe signing URL %s', async (link) => {
    http.json.mockResolvedValue({ data: { link } });
    await expect(
      adapter.signingLink(documentId, inviteId),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE' });
  });
  it('discards provider authentication codes and arbitrary history metadata', async () => {
    http.json.mockResolvedValue({
      document_history: [
        {
          unique_id: 'f'.repeat(40),
          document_id: documentId,
          event: 'added_signature',
          created: 1791800000,
          email: signer,
          ip_address: '192.0.2.1',
          field_id: signatureId,
          json_attributes: { authentication_code: 'secret-do-not-store' },
        },
      ],
    });
    const events = await adapter.history(documentId);
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('authentication_code');
    expect(JSON.stringify(events)).not.toContain('secret-do-not-store');
  });
  it('rejects a download that is not a PDF', async () => {
    http.request.mockResolvedValue(Buffer.from('<html>provider error</html>'));
    await expect(adapter.download(documentId, true)).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_INVALID_RESPONSE',
    });
  });
  it('uses stable original bytes for the template and the documented audited PDF endpoint for completion', async () => {
    http.request.mockResolvedValue(Buffer.from('%PDF-synthetic'));
    await adapter.download(documentId, false, true);
    expect(http.request).toHaveBeenLastCalledWith(
      'GET',
      `/document/${documentId}/download`,
    );
    await adapter.download(documentId, false);
    expect(http.request).toHaveBeenLastCalledWith(
      'GET',
      `/document/${documentId}/download?type=collapsed`,
    );
    await adapter.download(documentId, true);
    expect(http.request).toHaveBeenLastCalledWith(
      'GET',
      `/document/${documentId}/download/collapsed?with_history=1`,
    );
  });
});
