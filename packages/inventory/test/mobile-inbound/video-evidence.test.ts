import {
  CANONICAL_IDS,
  COLLECTIONS,
  createTestApp,
  makeCanonicalActor,
  makeCanonicalVideoEvidence,
  seedCanonicalMobileInboundScenario,
  type PresignMobileVideoDto,
} from '../../src/lib/mobile-inbound/shared';
import {
  C04_CONTROLLERS,
  C04_PROVIDERS,
  C04_ROUTES,
  VideoEvidenceController,
} from '../../src/lib/mobile-inbound/features/video-evidence';

const OPERATION_KEY = '44444444-4444-4444-8444-444444444444';
const SECOND_OPERATION_KEY = '55555555-5555-4555-8555-555555555555';
const OTHER_STAFF_USER_ID = '00000200-0000-4000-8000-000000000012';
const OTHER_RECEIPT_ID = '00000520-0000-4000-8000-000000000099';
const OLDER_EVIDENCE_ID = '00000530-0000-4000-8000-0000000000a1';
const NEWER_EVIDENCE_ID = '00000530-0000-4000-8000-0000000000a2';
const DELETED_EVIDENCE_ID = '00000530-0000-4000-8000-0000000000a3';
const OTHER_RECEIPT_EVIDENCE_ID = '00000530-0000-4000-8000-0000000000a4';
const FILE_SIZE_BYTES = 15_728_640;
const SHA256 = 'a'.repeat(64);
const VALID_NOTE = 'Video mở kiện và kiểm đếm';
const APP_NOW = '2026-11-15T10:00:00.000Z';

const VALID_PRESIGN_INPUT: PresignMobileVideoDto = {
  operationKey: OPERATION_KEY,
  contentType: 'video/mp4',
  fileSizeBytes: FILE_SIZE_BYTES,
  sha256: SHA256,
  note: VALID_NOTE,
};

type PresignInputOverrides = {
  readonly [K in keyof PresignMobileVideoDto]?: unknown;
};

function makePresignInput(
  overrides: PresignInputOverrides = {},
): PresignMobileVideoDto {
  // Test-only cast: boundary validation is exercised with values the DTO type forbids.
  return {
    ...VALID_PRESIGN_INPUT,
    ...overrides,
  } as unknown as PresignMobileVideoDto;
}

function createSubject() {
  const app = createTestApp({
    controllers: C04_CONTROLLERS,
    providers: C04_PROVIDERS,
    nowIso: APP_NOW,
  });
  return {
    app,
    controller: app.get(VideoEvidenceController),
    actor: makeCanonicalActor(),
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
  };
}

async function createReceivingSubject() {
  const subject = createSubject();
  await seedCanonicalMobileInboundScenario(subject.app.persistence, {
    preArrivedReceipt: true,
  });
  return subject;
}

const INVALID_PRESIGN_CASES = [
  {
    label: 'an unsupported content type',
    input: makePresignInput({ contentType: 'image/png' }),
    message: "contentType phải là 'video/mp4' hoặc 'video/webm'.",
  },
  {
    label: 'a file smaller than 12 bytes',
    input: makePresignInput({ fileSizeBytes: 11 }),
    message:
      'fileSizeBytes phải là số nguyên từ 12 byte đến 52428800 byte (50MB).',
  },
  {
    label: 'a file larger than 50MB',
    input: makePresignInput({ fileSizeBytes: 50 * 1024 * 1024 + 1 }),
    message:
      'fileSizeBytes phải là số nguyên từ 12 byte đến 52428800 byte (50MB).',
  },
  {
    label: 'a sha256 with uppercase hex characters',
    input: makePresignInput({ sha256: 'A'.repeat(64) }),
    message: 'sha256 phải là 64 ký tự hexadecimal chữ thường.',
  },
  {
    label: 'a sha256 that is not 64 hex characters',
    input: makePresignInput({ sha256: 'g'.repeat(64) }),
    message: 'sha256 phải là 64 ký tự hexadecimal chữ thường.',
  },
  {
    label: 'a note longer than 1000 characters',
    input: makePresignInput({ note: 'x'.repeat(1001) }),
    message: 'note không được vượt quá 1000 ký tự.',
  },
];

describe('VideoEvidenceController.presign', () => {
  it('returns presigned PUT details and persists session-scoped evidence', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();

    const result = await controller.presign(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      makePresignInput(),
    );

    expect(result).toMatchObject({
      method: 'PUT',
      expiresInSeconds: 900,
      objectKey: `evidence/${CANONICAL_IDS.TENANT_ID}/${CANONICAL_IDS.RECEIPT_ID}/${result.evidenceId}.mp4`,
    });
    expect(result.evidenceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(result.uploadUrl).toBe(
      `https://uploads.orca.local/${result.objectKey}?expires=900`,
    );

    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findById(result.evidenceId);
    expect(evidence).toMatchObject({
      tenantId: CANONICAL_IDS.TENANT_ID,
      warehouseId,
      receiptId: CANONICAL_IDS.RECEIPT_ID,
      receivingRecordId: null,
      uploadedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
      operationKey: OPERATION_KEY,
      contentType: 'video/mp4',
      fileSizeBytes: FILE_SIZE_BYTES,
      sha256: SHA256,
      note: VALID_NOTE,
      receivingRound: 1,
      createdAt: APP_NOW,
      verifiedAt: null,
      deletedAt: null,
    });
  });

  it('trims the note and accepts the webm content type', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();

    const result = await controller.presign(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      makePresignInput({
        operationKey: SECOND_OPERATION_KEY,
        contentType: 'video/webm',
        fileSizeBytes: 12,
        note: '  Quay mở kiện  ',
      }),
    );

    expect(result.objectKey.endsWith('.webm')).toBe(true);
    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findById(result.evidenceId);
    expect(evidence).toMatchObject({
      contentType: 'video/webm',
      fileSizeBytes: 12,
      note: 'Quay mở kiện',
    });
  });

  it.each(INVALID_PRESIGN_CASES)(
    'rejects $label with INBOUND.MOBILE_INVALID_INPUT and inserts no evidence',
    async ({ input, message }) => {
      const { app, controller, actor, warehouseId } =
        await createReceivingSubject();

      await expect(
        controller.presign(actor, warehouseId, CANONICAL_IDS.ASN_ID, input),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INBOUND.MOBILE_INVALID_INPUT',
        message,
      });

      const evidence = await app.persistence
        .collection(COLLECTIONS.RECEIPT_EVIDENCE)
        .findMany(() => true);
      expect(evidence).toHaveLength(0);
    },
  );

  it('rejects with INBOUND.RECEIPT_NOT_STARTED when C03 has not opened a session', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);

    await expect(
      controller.presign(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        makePresignInput(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.RECEIPT_NOT_STARTED',
      message: 'Chưa bắt đầu phiên kiểm hàng cho phiếu gửi hàng này.',
    });

    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findMany(() => true);
    expect(evidence).toHaveLength(0);
  });

  it('rejects with INBOUND.RECEIPT_STATE_INVALID when expectedRound is stale', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();

    await expect(
      controller.presign(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        makePresignInput({ expectedRound: 2 }),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.RECEIPT_STATE_INVALID',
      details: { expectedRound: 2, actualRound: 1 },
    });

    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findMany(() => true);
    expect(evidence).toHaveLength(0);
  });

  it('replays idempotently for the same operationKey and payload', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();
    const input = makePresignInput();

    const first = await controller.presign(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      input,
    );
    const replay = await controller.presign(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      input,
    );

    expect(replay).toEqual(first);
    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findMany(() => true);
    expect(evidence).toHaveLength(1);
  });

  it('rejects with INBOUND.IDEMPOTENCY_CONFLICT when the same operationKey carries a different payload', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();
    const input = makePresignInput();

    const first = await controller.presign(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      input,
    );

    await expect(
      controller.presign(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        makePresignInput({ sha256: 'b'.repeat(64) }),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.IDEMPOTENCY_CONFLICT',
      details: { operationKey: OPERATION_KEY },
    });

    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findMany(() => true);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.id).toBe(first.evidenceId);
  });

  it('rejects with INBOUND.ASN_NOT_FOUND when the ASN is outside the warehouse', async () => {
    const { controller } = await createReceivingSubject();
    const otherWarehouseActor = makeCanonicalActor({
      assignedWarehouseIds: [CANONICAL_IDS.OTHER_WAREHOUSE_ID],
    });

    await expect(
      controller.presign(
        otherWarehouseActor,
        CANONICAL_IDS.OTHER_WAREHOUSE_ID,
        CANONICAL_IDS.ASN_ID,
        makePresignInput(),
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'INBOUND.ASN_NOT_FOUND',
      message: 'Không tìm thấy phiếu gửi hàng',
    });
  });

  it('rejects with INBOUND.FORBIDDEN_WAREHOUSE_SCOPE for another assigned warehouse', async () => {
    const { app, controller, warehouseId } = await createReceivingSubject();
    const otherWarehouseActor = makeCanonicalActor({
      assignedWarehouseIds: [CANONICAL_IDS.OTHER_WAREHOUSE_ID],
    });

    await expect(
      controller.presign(
        otherWarehouseActor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        makePresignInput(),
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INBOUND.FORBIDDEN_WAREHOUSE_SCOPE',
    });

    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findMany(() => true);
    expect(evidence).toHaveLength(0);
  });
});

describe('VideoEvidenceController.confirm', () => {
  it('verifies the evidence when the uploader confirms', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();
    const presigned = await controller.presign(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      makePresignInput(),
    );

    const confirmed = await controller.confirm(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      presigned.evidenceId,
    );

    expect(confirmed).toEqual({
      evidenceId: presigned.evidenceId,
      receiptId: CANONICAL_IDS.RECEIPT_ID,
      contentType: 'video/mp4',
      fileSizeBytes: FILE_SIZE_BYTES,
      sha256: SHA256,
      verifiedAt: APP_NOW,
    });

    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findById(presigned.evidenceId);
    expect(evidence?.verifiedAt).toBe(APP_NOW);
  });

  it('returns the same confirmation when the evidence is already verified', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();
    const presigned = await controller.presign(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      makePresignInput(),
    );

    const first = await controller.confirm(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      presigned.evidenceId,
    );
    const second = await controller.confirm(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      presigned.evidenceId,
    );

    expect(second).toEqual(first);
    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findById(presigned.evidenceId);
    expect(evidence?.verifiedAt).toBe(APP_NOW);
  });

  it('rejects with INBOUND.EVIDENCE_UPLOADER_MISMATCH and leaves verifiedAt null when another staff confirms', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();
    const presigned = await controller.presign(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      makePresignInput(),
    );
    const otherStaffActor = makeCanonicalActor({
      platformUserId: OTHER_STAFF_USER_ID,
    });

    await expect(
      controller.confirm(
        otherStaffActor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        presigned.evidenceId,
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INBOUND.EVIDENCE_UPLOADER_MISMATCH',
      message: 'Chỉ người quay video mới được xác nhận video bằng chứng.',
    });

    const evidence = await app.persistence
      .collection(COLLECTIONS.RECEIPT_EVIDENCE)
      .findById(presigned.evidenceId);
    expect(evidence?.verifiedAt).toBeNull();
  });

  it('rejects with INBOUND.VIDEO_EVIDENCE_NOT_FOUND for an unknown evidence id', async () => {
    const { controller, actor, warehouseId } = await createReceivingSubject();

    await expect(
      controller.confirm(
        actor,
        warehouseId,
        CANONICAL_IDS.ASN_ID,
        CANONICAL_IDS.VIDEO_EVIDENCE_ID,
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'INBOUND.VIDEO_EVIDENCE_NOT_FOUND',
    });
  });
});

describe('VideoEvidenceController.list', () => {
  it('returns only active evidence of the current receipt, newest first', async () => {
    const { app, controller, actor, warehouseId } =
      await createReceivingSubject();
    const evidenceCollection = app.persistence.collection(
      COLLECTIONS.RECEIPT_EVIDENCE,
    );

    await evidenceCollection.insert(
      makeCanonicalVideoEvidence({
        id: OLDER_EVIDENCE_ID,
        createdAt: '2026-11-15T10:01:00.000Z',
        verifiedAt: null,
      }),
    );
    await evidenceCollection.insert(
      makeCanonicalVideoEvidence({
        id: NEWER_EVIDENCE_ID,
        createdAt: '2026-11-15T10:03:00.000Z',
        verifiedAt: '2026-11-15T10:04:00.000Z',
      }),
    );
    await evidenceCollection.insert(
      makeCanonicalVideoEvidence({
        id: DELETED_EVIDENCE_ID,
        createdAt: '2026-11-15T10:04:00.000Z',
        deletedAt: '2026-11-15T10:05:00.000Z',
      }),
    );
    await evidenceCollection.insert(
      makeCanonicalVideoEvidence({
        id: OTHER_RECEIPT_EVIDENCE_ID,
        receiptId: OTHER_RECEIPT_ID,
        createdAt: '2026-11-15T10:05:00.000Z',
      }),
    );

    const result = await controller.list(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
    );

    expect(result.map((summary) => summary.evidenceId)).toEqual([
      NEWER_EVIDENCE_ID,
      OLDER_EVIDENCE_ID,
    ]);
    expect(result[0]).toEqual({
      evidenceId: NEWER_EVIDENCE_ID,
      receiptId: CANONICAL_IDS.RECEIPT_ID,
      contentType: 'video/mp4',
      fileSizeBytes: FILE_SIZE_BYTES,
      sha256: SHA256,
      receivingRound: 1,
      createdAt: '2026-11-15T10:03:00.000Z',
      verifiedAt: '2026-11-15T10:04:00.000Z',
      objectKey: `evidence/${CANONICAL_IDS.TENANT_ID}/${CANONICAL_IDS.RECEIPT_ID}/unboxing.mp4`,
    });
    expect(result[0]).not.toHaveProperty('uploadedByPlatformUserId');
    expect(result[0]).not.toHaveProperty('operationKey');
  });
});

describe('C04 route precedence', () => {
  it('declares the static presign route before the dynamic confirm route', () => {
    const presignIndex = C04_ROUTES.findIndex(
      (route) => route.handler === 'presign',
    );
    const confirmIndex = C04_ROUTES.findIndex(
      (route) => route.handler === 'confirm',
    );
    const listRoute = C04_ROUTES.find((route) => route.handler === 'list');

    expect(presignIndex).toBeGreaterThanOrEqual(0);
    expect(confirmIndex).toBeGreaterThan(presignIndex);
    expect(C04_ROUTES[presignIndex]?.routeKind).toBe('STATIC');
    expect(C04_ROUTES[confirmIndex]?.routeKind).toBe('DYNAMIC');
    expect(listRoute).toMatchObject({ method: 'GET' });
  });
});
