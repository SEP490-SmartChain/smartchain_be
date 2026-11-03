import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type RateReceiverArea } from '@prisma/client';

import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import type { RateCsvPreviewDto } from '../dto/rate-intelligence.dto';

const CSV_COLUMNS = [
  'serviceCode',
  'originZone',
  'destZone',
  'receiverArea',
  'weightMinG',
  'weightMaxG',
  'baseWeightG',
  'basePriceVnd',
  'stepWeightG',
  'stepPriceVnd',
  'vatIncluded',
  'effectiveFrom',
] as const;

type CsvColumn = (typeof CSV_COLUMNS)[number];
type CsvRow = Record<CsvColumn, string>;

export interface RateImportServiceOption {
  id: string;
  carrierId: string;
  carrierCode: string;
  serviceCode: string;
  active: boolean;
}

export interface ValidRateSnapshotInput {
  serviceId: string;
  carrierId: string;
  serviceCode: string;
  originZone: string;
  destZone: string;
  receiverArea: RateReceiverArea;
  weightMinG: number;
  weightMaxG: number;
  baseWeightG: number;
  basePriceVnd: string;
  stepWeightG: number;
  stepPriceVnd: string;
  vatIncluded: boolean;
  effectiveFrom: Date;
}

interface CsvIssue {
  row: number;
  field: string;
  message: string;
}

function invalidCsv(message: string): never {
  throw new ApplicationError({
    category: 'VALIDATION',
    code: 'RATE_INTELLIGENCE.INVALID_CSV',
    message,
  });
}

function parseCsvRecords(csv: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const char = csv[index];
    if (char === '"') {
      if (quoted && csv[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (quoted || cell.length === 0) {
        quoted = !quoted;
      } else {
        invalidCsv('CSV contains a quote outside a quoted field.');
      }
    } else if (char === ',' && !quoted) {
      row.push(cell.trim());
      cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && csv[index + 1] === '\n') index += 1;
      row.push(cell.trim());
      cell = '';
      if (row.some((value) => value.length > 0)) records.push(row);
      row = [];
    } else {
      cell += char;
    }
  }
  if (quoted) invalidCsv('CSV ends inside a quoted field.');
  row.push(cell.trim());
  if (row.some((value) => value.length > 0)) records.push(row);
  if (records.length < 2)
    invalidCsv('CSV must include a header and at least one row.');
  if (records.length > 501)
    invalidCsv('CSV cannot contain more than 500 data rows.');
  return records;
}

function parseInteger(value: string, min: number, max: number): number | null {
  if (!/^(0|[1-9]\d{0,8})$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max
    ? parsed
    : null;
}

function parsePrice(value: string): string | null {
  if (!/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(value)) return null;
  return value;
}

function parseEffectiveDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T.*(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const calendarDate = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  )
    .toISOString()
    .slice(0, 10);
  const date = new Date(value);
  return calendarDate === `${match[1]}-${match[2]}-${match[3]}` &&
    Number.isFinite(date.getTime())
    ? date
    : null;
}

@Injectable()
export class RateIntelligenceService {
  constructor(private readonly db: PrismaService) {}

  previewCsv(
    csv: string,
    carrierCode: string,
    isSample: boolean,
    services: readonly RateImportServiceOption[],
  ) {
    if (Buffer.byteLength(csv, 'utf8') > 100_000 || csv.includes('\0'))
      invalidCsv('CSV must be UTF-8 text up to 100 KB.');
    const records = parseCsvRecords(csv.replace(/^\uFEFF/, ''));
    const header = records[0]?.map((value) => value.trim());
    if (
      !header ||
      header.length !== CSV_COLUMNS.length ||
      CSV_COLUMNS.some((column, index) => header[index] !== column)
    )
      invalidCsv(`CSV columns must be exactly: ${CSV_COLUMNS.join(', ')}.`);

    const activeServices = services.filter(
      (service) =>
        service.active && service.carrierCode === carrierCode.toUpperCase(),
    );
    const issues: CsvIssue[] = [];
    const valid: ValidRateSnapshotInput[] = [];
    const seen = new Set<string>();
    for (const [index, values] of records.slice(1).entries()) {
      const rowNumber = index + 2;
      if (values.length !== CSV_COLUMNS.length) {
        issues.push({
          row: rowNumber,
          field: 'row',
          message: 'Wrong number of columns.',
        });
        continue;
      }
      const row = Object.fromEntries(
        CSV_COLUMNS.map((column, columnIndex) => [
          column,
          values[columnIndex] ?? '',
        ]),
      ) as CsvRow;
      const service = activeServices.find(
        (candidate) => candidate.serviceCode === row.serviceCode,
      );
      if (!service)
        issues.push({
          row: rowNumber,
          field: 'serviceCode',
          message: 'Unknown or inactive service for selected carrier.',
        });
      const zonePattern = /^[A-Z0-9_-]{1,80}$/;
      if (!zonePattern.test(row.originZone))
        issues.push({
          row: rowNumber,
          field: 'originZone',
          message: 'Use 1–80 uppercase letters, digits, _ or -.',
        });
      if (!zonePattern.test(row.destZone))
        issues.push({
          row: rowNumber,
          field: 'destZone',
          message: 'Use 1–80 uppercase letters, digits, _ or -.',
        });
      if (row.receiverArea !== 'WARD' && row.receiverArea !== 'COMMUNE')
        issues.push({
          row: rowNumber,
          field: 'receiverArea',
          message: 'Use WARD or COMMUNE.',
        });
      const weightMinG = parseInteger(row.weightMinG, 0, 2_000_000);
      const weightMaxG = parseInteger(row.weightMaxG, 1, 2_000_001);
      const baseWeightG = parseInteger(row.baseWeightG, 1, 2_000_000);
      const stepWeightG = parseInteger(row.stepWeightG, 1, 2_000_000);
      const basePriceVnd = parsePrice(row.basePriceVnd);
      const stepPriceVnd = parsePrice(row.stepPriceVnd);
      if (weightMinG === null)
        issues.push({
          row: rowNumber,
          field: 'weightMinG',
          message: 'Expected an integer from 0 to 2,000,000.',
        });
      if (
        weightMaxG === null ||
        (weightMinG !== null && weightMaxG <= weightMinG)
      )
        issues.push({
          row: rowNumber,
          field: 'weightMaxG',
          message:
            'Must be greater than weightMinG and no more than 2,000,001.',
        });
      if (baseWeightG === null)
        issues.push({
          row: rowNumber,
          field: 'baseWeightG',
          message: 'Expected an integer from 1 to 2,000,000.',
        });
      if (stepWeightG === null)
        issues.push({
          row: rowNumber,
          field: 'stepWeightG',
          message: 'Expected an integer from 1 to 2,000,000.',
        });
      if (basePriceVnd === null)
        issues.push({
          row: rowNumber,
          field: 'basePriceVnd',
          message:
            'Expected a nonnegative VND amount with at most two decimals.',
        });
      if (stepPriceVnd === null)
        issues.push({
          row: rowNumber,
          field: 'stepPriceVnd',
          message:
            'Expected a nonnegative VND amount with at most two decimals.',
        });
      if (row.vatIncluded !== 'true' && row.vatIncluded !== 'false')
        issues.push({
          row: rowNumber,
          field: 'vatIncluded',
          message: 'Use true or false.',
        });
      const effectiveFromValue = parseEffectiveDate(row.effectiveFrom);
      const effectiveFrom = effectiveFromValue ?? new Date(Number.NaN);
      if (effectiveFromValue === null)
        issues.push({
          row: rowNumber,
          field: 'effectiveFrom',
          message: 'Use an ISO-8601 timestamp with timezone.',
        });
      if (
        !service ||
        weightMinG === null ||
        weightMaxG === null ||
        weightMaxG <= weightMinG ||
        baseWeightG === null ||
        stepWeightG === null ||
        basePriceVnd === null ||
        stepPriceVnd === null ||
        (row.receiverArea !== 'WARD' && row.receiverArea !== 'COMMUNE') ||
        !zonePattern.test(row.originZone) ||
        !zonePattern.test(row.destZone) ||
        effectiveFromValue === null
      )
        continue;
      const identity = [
        service.id,
        row.originZone,
        row.destZone,
        row.receiverArea,
        weightMinG,
        weightMaxG,
        effectiveFrom.toISOString(),
      ].join('|');
      if (seen.has(identity)) {
        issues.push({
          row: rowNumber,
          field: 'row',
          message: 'Duplicate route/weight/effective date in this file.',
        });
        continue;
      }
      seen.add(identity);
      valid.push({
        serviceId: service.id,
        carrierId: service.carrierId,
        serviceCode: service.serviceCode,
        originZone: row.originZone,
        destZone: row.destZone,
        receiverArea: row.receiverArea as RateReceiverArea,
        weightMinG,
        weightMaxG,
        baseWeightG,
        basePriceVnd,
        stepWeightG,
        stepPriceVnd,
        vatIncluded: row.vatIncluded === 'true',
        effectiveFrom,
      });
    }
    return {
      carrierCode: carrierCode.toUpperCase(),
      source: 'CONTRACT_IMPORT' as const,
      isSample,
      rowCount: records.length - 1,
      validCount: valid.length,
      issues,
      rows: issues.length === 0 ? valid : [],
    };
  }

  async importCsv(
    context: OrcaPlatformRlsContext,
    dto: RateCsvPreviewDto,
    services: readonly RateImportServiceOption[],
    idempotencyKey: string,
  ) {
    if (!/^[A-Za-z0-9._:-]{8,100}$/.test(idempotencyKey))
      invalidCsv('A valid Idempotency-Key header is required.');
    const preview = this.previewCsv(
      dto.csv,
      dto.carrierCode,
      dto.isSample,
      services,
    );
    if (preview.issues.length > 0 || preview.validCount === 0)
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'RATE_INTELLIGENCE.CSV_HAS_ERRORS',
        message: 'Fix all CSV validation errors before importing.',
        details: { issues: preview.issues },
      });
    const rows = preview.rows;
    const carrierId = rows[0]?.carrierId;
    if (!carrierId || rows.some((row) => row.carrierId !== carrierId))
      invalidCsv('Each import must contain services for exactly one carrier.');
    const contentHash = createHash('sha256')
      .update(`${dto.carrierCode}|${dto.isSample}|${dto.csv}`, 'utf8')
      .digest('hex');
    const actorId = context.platformUserId;
    if (!actorId) invalidCsv('A platform actor is required.');

    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.create' },
      async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'rate-import:' + actorId + ':' + idempotencyKey}, 0))`;
        const prior = await tx.rateCollectionJob.findFirst({
          where: { createdByPlatformUserId: actorId, idempotencyKey },
          select: {
            id: true,
            contentHash: true,
            recordCount: true,
            startedAt: true,
          },
        });
        if (prior) {
          if (prior.contentHash !== contentHash)
            throw new ApplicationError({
              category: 'CONFLICT',
              code: 'RATE_INTELLIGENCE.IDEMPOTENCY_CONFLICT',
              message:
                'This idempotency key was already used for different CSV content.',
            });
          return { ...prior, replayed: true };
        }
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'rate-snapshot:' + carrierId}, 0))`;
        const jobId = randomUUID();
        const now = new Date();
        await tx.rateCollectionJob.create({
          data: {
            id: jobId,
            carrierId,
            source: 'CONTRACT_IMPORT',
            environment: null,
            status: 'SUCCEEDED',
            startedAt: now,
            finishedAt: now,
            recordCount: rows.length,
            triggeredBy: 'MANUAL',
            isSample: dto.isSample,
            createdByPlatformUserId: actorId,
            idempotencyKey,
            contentHash,
          },
        });
        const snapshots: Prisma.RateSnapshotCreateManyInput[] = [];
        for (const row of rows) {
          const priorVersion = await tx.rateSnapshot.findFirst({
            where: {
              carrierId,
              serviceId: row.serviceId,
              originZone: row.originZone,
              destZone: row.destZone,
              receiverArea: row.receiverArea,
              weightMinG: row.weightMinG,
              weightMaxG: row.weightMaxG,
              effectiveFrom: row.effectiveFrom,
            },
            orderBy: { version: 'desc' },
            select: { version: true },
          });
          snapshots.push({
            collectionJobId: jobId,
            carrierId,
            serviceId: row.serviceId,
            originZone: row.originZone,
            destZone: row.destZone,
            receiverArea: row.receiverArea,
            weightMinG: row.weightMinG,
            weightMaxG: row.weightMaxG,
            baseWeightG: row.baseWeightG,
            basePriceVnd: new Prisma.Decimal(row.basePriceVnd),
            stepWeightG: row.stepWeightG,
            stepPriceVnd: new Prisma.Decimal(row.stepPriceVnd),
            vatIncluded: row.vatIncluded,
            effectiveFrom: row.effectiveFrom,
            version: (priorVersion?.version ?? 0) + 1,
            source: 'CONTRACT_IMPORT',
            environment: null,
            isSample: dto.isSample,
          });
        }
        await tx.rateSnapshot.createMany({ data: snapshots });
        return {
          id: jobId,
          recordCount: snapshots.length,
          startedAt: now,
          replayed: false,
        };
      },
    );
  }

  listJobs(context: OrcaPlatformRlsContext, limit = 100) {
    const safeLimit = Number.isInteger(limit)
      ? Math.min(Math.max(limit, 1), 500)
      : 100;
    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      (tx) =>
        tx.rateCollectionJob.findMany({
          take: safeLimit,
          orderBy: { startedAt: 'desc' },
          select: {
            id: true,
            source: true,
            environment: true,
            status: true,
            startedAt: true,
            finishedAt: true,
            recordCount: true,
            errorCode: true,
            triggeredBy: true,
            isSample: true,
            carrier: { select: { code: true, name: true } },
          },
        }),
    );
  }

  listSnapshots(
    context: OrcaPlatformRlsContext,
    carrierId?: string,
    limit = 500,
  ) {
    const safeLimit = Number.isInteger(limit)
      ? Math.min(Math.max(limit, 1), 500)
      : 100;
    return this.db.withOrcaContext(
      { ...context, action: 'carrier_purchase.read' },
      (tx) =>
        tx.rateSnapshot.findMany({
          where: carrierId ? { carrierId } : undefined,
          take: safeLimit,
          orderBy: [{ recordedAt: 'desc' }, { id: 'asc' }],
          select: {
            id: true,
            carrierId: true,
            serviceId: true,
            originZone: true,
            destZone: true,
            receiverArea: true,
            weightMinG: true,
            weightMaxG: true,
            baseWeightG: true,
            basePriceVnd: true,
            stepWeightG: true,
            stepPriceVnd: true,
            vatIncluded: true,
            effectiveFrom: true,
            recordedAt: true,
            version: true,
            source: true,
            environment: true,
            isSample: true,
            carrier: { select: { code: true, name: true } },
            service: { select: { code: true, name: true } },
          },
        }),
    );
  }
}
