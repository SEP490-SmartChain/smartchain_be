import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type ServiceTariffLine,
  type ServiceTariffVersion,
} from '@prisma/client';

import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';
import { type AuthPrincipal, buildOrcaContext, decideRoles } from '@orca/iam';
import {
  SERVICE_FEE_UNITS,
  type ServiceFeeType,
  type CursorPaginatedData,
} from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { canonicalJson } from '../domain/commercial.rules';
import {
  validateServiceLines,
  type ServicePriceLine,
} from '../domain/service-pricing';
import type {
  CloseServiceTariffDto,
  ListServiceTariffsDto,
  ReviseServiceTariffDto,
  UpdateServiceTariffDto,
  WriteServiceTariffDto,
} from '../dto/service-tariff.dto';

export function servicePriceLine(row: ServiceTariffLine): ServicePriceLine {
  if (!Object.hasOwn(SERVICE_FEE_UNITS, row.feeType))
    throw commercialError(
      'UNSUPPORTED_SERVICE_FEE',
      'This tariff has an unsupported service fee.',
      'VALIDATION',
    );
  const type = row.feeType as ServiceFeeType;
  const policy = row.roundingPolicy;
  if (
    !policy ||
    typeof policy !== 'object' ||
    Array.isArray(policy) ||
    policy['rounding'] !== 'CEIL_VND' ||
    policy['version'] !== 1
  )
    throw commercialError(
      'TARIFF_ROUNDING_UNAVAILABLE',
      'Publish an explicit supported service rounding policy.',
      'VALIDATION',
    );
  return {
    feeType: type,
    unit: row.unit,
    lowerBound: row.lowerBound.toString(),
    upperBound: row.upperBound?.toString() ?? null,
    unitPriceVnd: row.unitPriceVnd.toFixed(0),
    rounding: 'CEIL_VND',
  };
}

function view(row: ServiceTariffVersion & { lines: ServiceTariffLine[] }) {
  return {
    id: row.id,
    code: row.code,
    versionNo: row.versionNo,
    status: row.status,
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
    lines: row.lines.map(servicePriceLine),
  };
}
export type ServiceTariffView = ReturnType<typeof view>;

@Injectable()
export class ServiceTariffService {
  constructor(private readonly db: PrismaService) {}

  private context(
    actor: AuthPrincipal,
    operation: 'read' | 'create' | 'update',
  ): OrcaPlatformRlsContext {
    const context = buildOrcaContext(actor, `service_tariff.${operation}`);
    if (
      context.actorScope !== 'PLATFORM' ||
      !decideRoles(actor, ['ORCA_ADMIN', 'ORCA_ACCOUNTANT']).allowed
    )
      throw commercialError(
        'TARIFF_AUTHORITY_REQUIRED',
        'A current platform tariff authority is required.',
        'AUTHORIZATION',
      );
    return context;
  }

  async list(
    actor: AuthPrincipal,
    query: ListServiceTariffsDto,
  ): Promise<CursorPaginatedData<ServiceTariffView>> {
    return this.db.withOrcaContext(this.context(actor, 'read'), async (tx) => {
      const rows = await tx.serviceTariffVersion.findMany({
        where: query.cursor ? { id: { gt: query.cursor } } : {},
        include: {
          lines: { orderBy: [{ feeType: 'asc' }, { lowerBound: 'asc' }] },
        },
        orderBy: { id: 'asc' },
        take: query.limit + 1,
      });
      const items = rows.slice(0, query.limit).map(view);
      return {
        items,
        pagination: {
          limit: query.limit,
          hasNext: rows.length > query.limit,
          nextCursor:
            rows.length > query.limit ? (items.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  async write(
    actor: AuthPrincipal,
    input: WriteServiceTariffDto | UpdateServiceTariffDto,
    id?: string,
  ): Promise<ServiceTariffView> {
    validateServiceLines(input.lines);
    const from = new Date(input.effectiveFrom);
    const to = input.effectiveTo ? new Date(input.effectiveTo) : null;
    if (
      !Number.isFinite(from.getTime()) ||
      (to && (!Number.isFinite(to.getTime()) || to <= from))
    )
      throw commercialError(
        'TARIFF_INTERVAL_INVALID',
        'The tariff end must follow its start.',
        'VALIDATION',
      );
    return this.transact(
      this.context(actor, id ? 'update' : 'create'),
      async (tx) => {
        // Serialize versions of one price-list code, including concurrent first-version creation.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'service-tariff:' + input.code},0))`;
        const old = id ? await this.lock(tx, id) : null;
        if (
          old &&
          (old.status !== 'DRAFT' ||
            !('expectedUpdatedAt' in input) ||
            old.updatedAt.toISOString() !== input.expectedUpdatedAt)
        )
          this.stale();
        if (
          old &&
          (old.code !== input.code || old.versionNo !== input.versionNo)
        )
          throw commercialError(
            'TARIFF_IDENTITY_IMMUTABLE',
            'Create a new draft to change the code or version.',
          );
        const data = {
          code: input.code,
          versionNo: input.versionNo,
          effectiveFrom: from,
          effectiveTo: to,
        };
        const row = old
          ? await tx.serviceTariffVersion.update({ where: { id }, data })
          : await tx.serviceTariffVersion.create({
              data: {
                ...data,
                status: 'DRAFT',
                publishedByPlatformUserId: actor.userId,
              },
            });
        if (old)
          await tx.serviceTariffLine.deleteMany({
            where: { tariffVersionId: row.id },
          });
        await tx.serviceTariffLine.createMany({
          data: input.lines.map((line) => ({
            tariffVersionId: row.id,
            feeType: line.feeType,
            unit: line.unit,
            lowerBound: line.lowerBound,
            upperBound: line.upperBound ?? null,
            unitPriceVnd: line.unitPriceVnd,
            roundingPolicy: { rounding: line.rounding, version: 1 },
          })),
        });
        const result = view(
          await tx.serviceTariffVersion.findUniqueOrThrow({
            where: { id: row.id },
            include: { lines: true },
          }),
        );
        await this.audit(
          tx,
          actor,
          row.id,
          old ? 'updated' : 'created',
          input.reason,
          old ? view(old) : null,
          result,
        );
        return result;
      },
    );
  }

  async publish(
    actor: AuthPrincipal,
    id: string,
    input: ReviseServiceTariffDto,
  ): Promise<ServiceTariffView> {
    return this.transact(this.context(actor, 'update'), async (tx) => {
      const initial = await tx.serviceTariffVersion.findUnique({
        where: { id },
      });
      if (!initial)
        throw commercialError(
          'TARIFF_NOT_FOUND',
          'The service tariff is unavailable.',
          'NOT_FOUND',
        );
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'service-tariff:' + initial.code},0))`;
      const row = await this.lock(tx, id);
      if (
        row.status !== 'DRAFT' ||
        row.updatedAt.toISOString() !== input.expectedUpdatedAt
      )
        this.stale();
      validateServiceLines(row.lines.map(servicePriceLine));
      if (row.effectiveTo && row.effectiveTo <= new Date())
        throw commercialError(
          'TARIFF_EXPIRED',
          'An expired tariff cannot be published.',
          'VALIDATION',
        );
      const overlap = await tx.serviceTariffVersion.findFirst({
        where: {
          id: { not: id },
          code: row.code,
          status: 'PUBLISHED',
          ...(row.effectiveTo
            ? { effectiveFrom: { lt: row.effectiveTo } }
            : {}),
          OR: [
            { effectiveTo: null },
            { effectiveTo: { gt: row.effectiveFrom } },
          ],
        },
      });
      if (overlap)
        throw commercialError(
          'TARIFF_PERIOD_OVERLAP',
          'Close the existing effective window before publishing its successor.',
        );
      const result = view(
        await tx.serviceTariffVersion.update({
          where: { id },
          data: {
            status: 'PUBLISHED',
            publishedByPlatformUserId: actor.userId,
          },
          include: { lines: true },
        }),
      );
      await this.audit(
        tx,
        actor,
        id,
        'published',
        input.reason,
        view(row),
        result,
      );
      return result;
    });
  }

  async close(
    actor: AuthPrincipal,
    id: string,
    input: CloseServiceTariffDto,
  ): Promise<ServiceTariffView> {
    return this.transact(this.context(actor, 'update'), async (tx) => {
      const row = await this.lock(tx, id);
      if (
        row.status !== 'PUBLISHED' ||
        row.updatedAt.toISOString() !== input.expectedUpdatedAt
      )
        this.stale();
      const to = new Date(input.effectiveTo);
      if (
        !Number.isFinite(to.getTime()) ||
        to <= row.effectiveFrom ||
        to <= new Date() ||
        (row.effectiveTo && to > row.effectiveTo)
      )
        throw commercialError(
          'TARIFF_INTERVAL_INVALID',
          'Only a future, shorter effective window is permitted.',
          'VALIDATION',
        );
      const result = view(
        await tx.serviceTariffVersion.update({
          where: { id },
          data: { effectiveTo: to },
          include: { lines: true },
        }),
      );
      await this.audit(
        tx,
        actor,
        id,
        'closed',
        input.reason,
        view(row),
        result,
      );
      return result;
    });
  }

  private async lock(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM service_tariff_versions WHERE id=${id}::uuid FOR UPDATE`;
    const row = await tx.serviceTariffVersion.findUnique({
      where: { id },
      include: { lines: true },
    });
    if (!row)
      throw commercialError(
        'TARIFF_NOT_FOUND',
        'The service tariff is unavailable.',
        'NOT_FOUND',
      );
    return row;
  }

  private stale(): never {
    throw commercialError(
      'TARIFF_STALE_OR_PUBLISHED',
      'Reload the current draft; published content requires a new version.',
    );
  }

  private async audit(
    tx: Prisma.TransactionClient,
    actor: AuthPrincipal,
    id: string,
    action: string,
    reason: string,
    before: object | null,
    after: object,
  ): Promise<void> {
    await tx.outboxEvent.createMany({
      data: {
        id: randomUUID(),
        aggregateType: 'service_tariff',
        aggregateId: id,
        type: 'service_tariff.' + action,
        ownerScope: 'PLATFORM',
        tenantId: null,
        payload: JSON.parse(
          canonicalJson({
            actorId: actor.userId,
            reason: reason.trim(),
            before,
            after,
          }),
        ) as Prisma.InputJsonValue,
      },
    });
  }

  private async transact<T>(
    context: OrcaPlatformRlsContext,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.withOrcaContext(context, operation);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2004'].includes(error.code)
      )
        throw commercialError(
          'TARIFF_CONFLICT',
          'The tariff conflicts with an existing version or effective window.',
        );
      throw error;
    }
  }
}
