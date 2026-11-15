/**
 * P3 canonical contract spec (build/test tooling only).
 *
 * Runtime checks:
 * - every canonical request passes the same global ValidationPipe rules the API
 *   uses (whitelist + forbidNonWhitelisted + transform);
 * - every negative fixture is rejected with HTTP 400 semantics;
 * - response fixtures match the generated wire manifest (keys, required flags,
 *   nullability, enum membership, UUID format) and never leak the PII canary;
 * - generated artifact checksums are derived from production source bytes and
 *   are stable/detect tampering.
 *
 * Compile-time checks (via `tsc -p scripts/p3/tsconfig.json`):
 * - the hand-authored fixtures satisfy the source-derived contract;
 * - @ts-expect-error cases prove wrong field types/required fields are rejected;
 * - the generated wire types stay structurally compatible with source DTOs.
 */
import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CountAssignmentDto,
  CountObservationDto,
  CountPlanDto,
  DispositionConfirmDto,
  DispositionRequestDto,
  PutbackConfirmDto,
  PutbackRequestDto,
  PutbackRetargetDto,
  RecallLotDto,
  RecallNotifyDto,
  ReturnArrivalDto,
  ReturnAuthorizeDto,
  ReturnInspectDto,
  ReturnRequestDto,
  ReturnReviewDto,
  ReturnStockDto,
  WorkflowCommandDto,
  WorkflowEvidenceDto,
  WorkflowListQueryDto,
  WorkflowReviewDto,
} from '@orca/inventory';
import {
  P3_WIRE,
  type P3WireRequests,
  type P3WireResponses,
} from '../../docs/p3/contracts/p3-wire.generated';
import {
  canonicalFixtures,
  INVALID_REQUEST_FIXTURES,
  PII_CANARY,
  STAFF_BLIND_COUNT_LINE,
  type CanonicalFixtures,
} from './contract-fixtures';
import {
  P3_SOURCE_FILES,
  type P3Requests,
  type P3Responses,
} from './contracts';

const REPO_ROOT = process.cwd();
const WIRE_RELATIVE_PATH = 'docs/p3/contracts/p3-wire.generated.ts';
const FIXTURES_RELATIVE_PATH = 'docs/p3/contracts/canonical-fixtures.json';

const requestDtoByContract: {
  [K in keyof P3Requests]: new () => object;
} = {
  countPlan: CountPlanDto,
  countAssignment: CountAssignmentDto,
  countObservation: CountObservationDto,
  countReview: WorkflowReviewDto,
  countCommand: WorkflowCommandDto,
  countEvidence: WorkflowEvidenceDto,
  workflowListQuery: WorkflowListQueryDto,
  disposalRequest: DispositionRequestDto,
  disposalReview: WorkflowReviewDto,
  disposalExecute: DispositionConfirmDto,
  putbackRequest: PutbackRequestDto,
  putbackRetarget: PutbackRetargetDto,
  putbackConfirm: PutbackConfirmDto,
  returnRequest: ReturnRequestDto,
  returnAuthorize: ReturnAuthorizeDto,
  returnArrival: ReturnArrivalDto,
  returnInspect: ReturnInspectDto,
  returnReview: ReturnReviewDto,
  returnStock: ReturnStockDto,
  recall: RecallLotDto,
  recallNotify: RecallNotifyDto,
};

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

type WireField = {
  readonly kind:
    | 'string'
    | 'number'
    | 'boolean'
    | 'null'
    | 'array'
    | 'object'
    | 'map'
    | 'union';
  readonly optional?: boolean;
  readonly nullable?: boolean;
  readonly enum?: readonly (string | boolean)[];
  readonly format?: string;
  readonly ref?: string;
  readonly items?: WireField;
  readonly values?: WireField;
  readonly of?: readonly WireField[];
};
const wire = P3_WIRE as unknown as {
  schemaVersion: number;
  sourceSha: string;
  roots: {
    requests: Record<string, string>;
    responses: Record<string, string>;
  };
  types: Record<string, { fields: Record<string, WireField> }>;
};

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
function fieldsOf(typeName: string): Record<string, WireField> {
  const entry = wire.types[typeName];
  if (!entry) throw new Error(`Missing generated wire type ${typeName}`);
  return entry.fields;
}
function isIsoDate(value: string): boolean {
  return !Number.isNaN(Date.parse(value)) && value.includes('T');
}

/**
 * Assert one fixture value against the generated manifest for the same type
 * the contract root points at. Nullability/optionality/enums are checked, so a
 * fixture cannot silently disagree with the frozen wire artifact.
 */
function assertFixture(
  value: unknown,
  field: WireField,
  location: string,
  errors: string[],
): void {
  if (value === null) {
    if (!field.nullable) errors.push(`${location}: null not allowed`);
    return;
  }
  if (field.enum && !field.enum.includes(value as string | boolean))
    errors.push(
      `${location}: ${JSON.stringify(value)} not in enum ${JSON.stringify(
        field.enum,
      )}`,
    );
  switch (field.kind) {
    case 'string':
      if (typeof value !== 'string') {
        errors.push(`${location}: expected string`);
        return;
      }
      if (field.format === 'uuid' && !/^[0-9a-f-]{36}$/i.test(value))
        errors.push(`${location}: invalid uuid format`);
      if (field.format === 'date-time' && !isIsoDate(value))
        errors.push(`${location}: invalid date-time format`);
      return;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value))
        errors.push(`${location}: expected finite number`);
      return;
    case 'boolean':
      if (typeof value !== 'boolean')
        errors.push(`${location}: expected boolean`);
      return;
    case 'array':
      if (!Array.isArray(value) || !field.items) {
        errors.push(`${location}: expected array`);
        return;
      }
      value.forEach((item, index) =>
        assertFixture(
          item,
          field.items as WireField,
          `${location}[${index}]`,
          errors,
        ),
      );
      return;
    case 'map':
      if (typeof value !== 'object' || Array.isArray(value) || !field.values) {
        errors.push(`${location}: expected object map`);
        return;
      }
      for (const [key, item] of Object.entries(value))
        assertFixture(item, field.values, `${location}.${key}`, errors);
      return;
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value) || !field.ref) {
        errors.push(`${location}: expected object ${field.ref ?? '?'}`);
        return;
      }
      assertObject(
        value as Record<string, unknown>,
        field.ref,
        location,
        errors,
      );
      return;
    }
    case 'union':
      if (
        !field.of?.some((member) => {
          const nested: string[] = [];
          assertFixture(value, member, location, nested);
          return nested.length === 0;
        })
      )
        errors.push(`${location}: no union member matched`);
      return;
    default:
      errors.push(`${location}: unsupported manifest field kind`);
  }
}
function assertObject(
  value: Record<string, unknown>,
  typeName: string,
  location: string,
  errors: string[],
): void {
  const fields = fieldsOf(typeName);
  for (const [key, field] of Object.entries(fields)) {
    if (!(key in value)) {
      if (!field.optional)
        errors.push(`${location}.${key}: required key missing`);
      continue;
    }
    assertFixture(value[key], field, `${location}.${key}`, errors);
  }
  for (const key of Object.keys(value))
    if (!(key in fields)) errors.push(`${location}.${key}: unknown wire field`);
}
function assertRootFixture(
  fixture: Record<string, unknown>,
  category: 'requests' | 'responses',
  root: string,
): string[] {
  const typeName = wire.roots[category][root];
  if (!typeName) throw new Error(`Missing wire root ${category}.${root}`);
  const errors: string[] = [];
  assertObject(fixture, typeName, root, errors);
  return errors;
}

/** Recursively verify that every `ref` used by the manifest exists. */
function collectRefs(field: WireField, refs: string[] = []): string[] {
  if (field.ref) refs.push(field.ref);
  if (field.items) collectRefs(field.items, refs);
  if (field.values) collectRefs(field.values, refs);
  for (const member of field.of ?? []) collectRefs(member, refs);
  return refs;
}

describe('P3 canonical wire contract', () => {
  const fixtures: CanonicalFixtures = canonicalFixtures();
  const sourceSha = createHash('sha256')
    .update(
      [...P3_SOURCE_FILES]
        .sort()
        .map(
          (relative) =>
            `${relative}\n${readFileSync(
              path.join(REPO_ROOT, relative),
              'utf8',
            )}\n`,
        )
        .join(''),
    )
    .digest('hex');

  it('generated wire artifact is schema v1 and matches production source bytes', () => {
    expect(wire.schemaVersion).toBe(1);
    expect(wire.sourceSha).toBe(sourceSha);
  });

  it('generated artifact hash and canonical fixture manifest agree', () => {
    const wireText = readFileSync(
      path.join(REPO_ROOT, WIRE_RELATIVE_PATH),
      'utf8',
    );
    const fixtureManifest = JSON.parse(
      readFileSync(path.join(REPO_ROOT, FIXTURES_RELATIVE_PATH), 'utf8'),
    ) as { wireSha: string; sourceSha: string };
    expect(sha256(wireText)).toBe(fixtureManifest.wireSha);
    expect(fixtureManifest.sourceSha).toBe(sourceSha);
    const tampered = wireText.replace(
      'operationId: string;',
      'operationId: number;',
    );
    expect(tampered).not.toBe(wireText);
    expect(sha256(tampered)).not.toBe(fixtureManifest.wireSha);
  });

  it('covers every request and response root exactly once', () => {
    expect(Object.keys(wire.roots.requests).sort()).toEqual(
      Object.keys(fixtures.requests).sort(),
    );
    expect(Object.keys(wire.roots.responses).sort()).toEqual(
      Object.keys(fixtures.responses).sort(),
    );
    expect(Object.values(wire.roots.requests).sort()).toEqual(
      Object.keys(fixtures.requests)
        .map((root) => wire.roots.requests[root])
        .sort(),
    );
  });

  it('every manifest ref resolves to a generated type', () => {
    const refs = Object.values(wire.types)
      .flatMap((type) => Object.values(type.fields))
      .flatMap((field) => collectRefs(field));
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of new Set(refs))
      expect(Object.keys(wire.types)).toContain(ref);
  });

  it('canonical request fixtures pass the real global ValidationPipe rules', async () => {
    for (const [root, dto] of Object.entries(requestDtoByContract)) {
      const payload = (fixtures.requests as Record<string, unknown>)[root];
      expect(payload).toBeDefined();
      await expect(
        pipe.transform(payload, { type: 'body', metatype: dto }),
      ).resolves.toBeDefined();
    }
  });

  it('negative request fixtures are rejected by the real global ValidationPipe rules', async () => {
    for (const invalid of INVALID_REQUEST_FIXTURES) {
      const dto = requestDtoByContract[invalid.contract];
      let rejection: unknown;
      try {
        await pipe.transform(invalid.payload, { type: 'body', metatype: dto });
      } catch (error) {
        rejection = error;
      }
      expect(rejection).toBeInstanceOf(BadRequestException);
      expect((rejection as BadRequestException).getStatus()).toBe(400);
      expect((rejection as BadRequestException).message).toBeTruthy();
    }
  });

  it('canonical request fixtures match generated keys/required/enums', () => {
    for (const [root, payload] of Object.entries(fixtures.requests)) {
      expect(
        assertRootFixture(payload as Record<string, unknown>, 'requests', root),
      ).toEqual([]);
    }
  });

  it('canonical response fixtures match generated keys/types/nullability/enums', () => {
    for (const [root, payload] of Object.entries(fixtures.responses)) {
      expect(
        assertRootFixture(
          payload as Record<string, unknown>,
          'responses',
          root,
        ),
      ).toEqual([]);
    }
  });

  it('Staff blind count projection omits manager-only quantities at the key level', () => {
    const lineFields = fieldsOf('CountPageViewItemsItemLinesItem');
    const staffKeys = Object.keys(STAFF_BLIND_COUNT_LINE);
    expect(staffKeys).not.toContain('expectedQty');
    expect(staffKeys).not.toContain('varianceQty');
    expect(staffKeys).not.toContain('variancePercent');
    for (const key of staffKeys) expect(lineFields[key]).toBeDefined();
    expect(lineFields.expectedQty?.optional).toBe(true);
    expect(lineFields.varianceQty?.optional).toBe(true);
    expect(lineFields.variancePercent?.optional).toBe(true);
    const managerLine = fixtures.responses.countPage.items[0]?.lines[0];
    expect(managerLine?.expectedQty).toBe(2);
  });

  it('affected recall projection carries masked contact values and no PII canary', () => {
    const serialized = JSON.stringify({
      requests: fixtures.requests,
      responses: fixtures.responses,
    });
    expect(serialized).not.toContain(PII_CANARY);
    for (const row of fixtures.responses.affectedPage.items) {
      expect(row.phone).toContain('*');
      expect(row.name).toContain('*');
      expect(row.phone.length).toBeGreaterThan(3);
    }
  });

  it('generated wire types stay structurally compatible with source contract', () => {
    const requestPlan: P3WireRequests['countPlan'] =
      fixtures.requests.countPlan;
    const responseTrace: P3WireResponses['tracePage'] =
      fixtures.responses.tracePage;
    const responseRecall: P3WireResponses['recallResult'] =
      fixtures.responses.recallResult;
    expect(requestPlan.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(responseTrace.items).toHaveLength(1);
    expect(responseRecall.status).toBe('RECALLED');
  });
});

// ---------------------------------------------------------------------------
// Compile-time negative cases. Removing or weakening a required field, changing
// a type or nullability must make `tsc -p scripts/p3/tsconfig.json` fail here.
// ---------------------------------------------------------------------------
/* eslint-disable @typescript-eslint/no-unused-vars */
const typedRequestContract: P3Requests = canonicalFixtures().requests;
const typedResponseContract: P3Responses = canonicalFixtures().responses;

// @ts-expect-error operationId is a string, never a number
const wrongOperationId: P3Requests['countPlan']['operationId'] = 42;
// @ts-expect-error assigneeId is required on a count plan
const missingAssignee: P3Requests['countPlan'] = {
  operationId: '00000000-0000-4000-8000-000000000101',
  reason: 'missing assignee',
};
// @ts-expect-error rear return decision is APPROVE|CORRECT, not the count enum
const wrongReturnDecision: P3Requests['returnReview']['decision'] = 'REJECT';
// @ts-expect-error trace nextCursor is string|null, never a number
const wrongCursor: P3Responses['tracePage']['nextCursor'] = 7;
const wireLineWithExtraField: P3WireRequests['countObservation'] = {
  ...canonicalFixtures().requests.countObservation,
  // @ts-expect-error generated wire contract has no unknown field
  unexpectedField: true,
};
/* eslint-enable @typescript-eslint/no-unused-vars */
