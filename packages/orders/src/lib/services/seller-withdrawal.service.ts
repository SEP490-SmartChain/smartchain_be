import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { OrderAddressDirectory } from '@orca/catalog';
import { RealtimeEventBusPort } from '@orca/shared';
import { orderIntakeError } from '../domain/order-intake.errors';
import type {
  CreateWithdrawalDto,
  WithdrawalAddressDto,
} from '../dto/withdrawal.dto';

const SCOPE = 'orders:withdrawal:v1';
export interface WithdrawalChoice {
  warehouseId: string;
  warehouseName: string;
  productId: string;
  sku: string;
  productName: string;
  lotId: string;
  lotCode: string;
  availableQty: number;
}
@Injectable()
export class SellerWithdrawalService {
  constructor(
    private readonly db: PrismaService,
    private readonly directory: OrderAddressDirectory,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  private scope(context: OrcaDatabaseContext) {
    if (
      context.actorScope !== 'TENANT' ||
      !['withdrawal.create', 'withdrawal.update'].includes(context.action)
    )
      throw orderIntakeError(
        'ORDERS.WITHDRAWAL_FORBIDDEN',
        'AUTHORIZATION',
        'Seller Owner withdrawal scope is required.',
      );
    return context;
  }
  private async authorize(tx: Prisma.TransactionClient, seller: string) {
    const [row] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_withdrawal_scope(${seller}::uuid) AS allowed`;
    if (!row?.allowed)
      throw orderIntakeError(
        'ORDERS.WITHDRAWAL_FORBIDDEN',
        'AUTHORIZATION',
        'A live Seller Owner grant is required.',
      );
  }
  async locations(context: OrcaDatabaseContext) {
    const scope = this.scope(context);
    await this.db.withOrcaContext(scope, (tx) =>
      this.authorize(tx, scope.tenantId),
    );
    return this.directory.get();
  }
  async options(context: OrcaDatabaseContext, after?: string) {
    const scope = this.scope(context);
    let cursor: string[] | null = null;
    if (after) {
      const values = after.split('_');
      if (
        values.length !== 3 ||
        values.some(
          (s) =>
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              s,
            ),
        )
      )
        throw orderIntakeError(
          'ORDERS.INVALID_CURSOR',
          'VALIDATION',
          'Invalid withdrawal cursor.',
        );
      cursor = values;
    }
    return this.db.withOrcaContext(scope, async (tx) => {
      await this.authorize(tx, scope.tenantId);
      const address = await tx.sellerWithdrawalAddress.findUnique({
        where: { tenantId: scope.tenantId },
        select: {
          recipientName: true,
          recipientPhone: true,
          address: true,
          provinceCode: true,
          wardCode: true,
          version: true,
        },
      });
      const choices = await this.choices(tx, scope.tenantId, undefined, cursor);
      const hasNext = choices.length > 200,
        items = choices.slice(0, 200),
        last = items.at(-1);
      return {
        address,
        items,
        nextCursor:
          hasNext && last
            ? [last.warehouseId, last.productId, last.lotId].join('_')
            : null,
      };
    });
  }
  async registerAddress(
    context: OrcaDatabaseContext,
    input: WithdrawalAddressDto,
  ) {
    const scope = this.scope(context),
      locations = await this.directory.get();
    if (scope.action !== 'withdrawal.update')
      throw orderIntakeError(
        'ORDERS.WITHDRAWAL_FORBIDDEN',
        'AUTHORIZATION',
        'Address registration scope is required.',
      );
    if (
      !locations.some(
        (l) =>
          l.type === 'WARD' &&
          l.code === input.wardCode &&
          l.parentCode === input.provinceCode,
      )
    )
      throw orderIntakeError(
        'ORDERS.INVALID_ADDRESS',
        'VALIDATION',
        'Select a province and its ward.',
      );
    if (!input.recipientName.trim() || input.address.trim().length < 5)
      throw orderIntakeError(
        'ORDERS.INVALID_ADDRESS',
        'VALIDATION',
        'Complete the registered return address.',
      );
    return this.db.withOrcaContext(scope, async (tx) => {
      await this.authorize(tx, scope.tenantId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.tenantId},0))`;
      const previous = await tx.sellerWithdrawalAddress.findUnique({
        where: { tenantId: scope.tenantId },
      });
      if (
        previous?.version === input.expectedVersion + 1 &&
        previous.recipientName === input.recipientName.trim() &&
        previous.recipientPhone === input.recipientPhone &&
        previous.address === input.address.trim() &&
        previous.provinceCode === input.provinceCode &&
        previous.wardCode === input.wardCode
      ) {
        return {
          recipientName: previous.recipientName,
          recipientPhone: previous.recipientPhone,
          address: previous.address,
          provinceCode: previous.provinceCode,
          wardCode: previous.wardCode,
          version: previous.version,
        };
      }
      if ((previous?.version ?? 0) !== input.expectedVersion)
        throw orderIntakeError(
          'ORDERS.STALE_VERSION',
          'CONFLICT',
          'Reload the registered address before editing.',
        );
      const values = {
        recipientName: input.recipientName.trim(),
        recipientPhone: input.recipientPhone,
        address: input.address.trim(),
        provinceCode: input.provinceCode,
        wardCode: input.wardCode,
        updatedByUserId: scope.sellerUserId,
        version: input.expectedVersion + 1,
      };
      if (previous)
        await tx.sellerWithdrawalAddress.update({
          where: { tenantId: scope.tenantId },
          data: values,
        });
      else
        await tx.sellerWithdrawalAddress.create({
          data: { tenantId: scope.tenantId, ...values },
        });
      await tx.outboxEvent.createMany({
        data: [
          {
            id: randomUUID(),
            tenantId: scope.tenantId,
            aggregateType: 'withdrawal_address',
            aggregateId: scope.tenantId,
            type: 'seller.withdrawal_address_registered',
            payload: {
              version: 1,
              addressVersion: values.version,
              actorId: scope.sellerUserId,
            },
          },
        ],
      });
      return {
        recipientName: values.recipientName,
        recipientPhone: values.recipientPhone,
        address: values.address,
        provinceCode: values.provinceCode,
        wardCode: values.wardCode,
        version: values.version,
      };
    });
  }
  async create(context: OrcaDatabaseContext, input: CreateWithdrawalDto) {
    const scope = this.scope(context);
    if (scope.action !== 'withdrawal.create')
      throw orderIntakeError(
        'ORDERS.WITHDRAWAL_FORBIDDEN',
        'AUTHORIZATION',
        'Withdrawal creation scope is required.',
      );
    if (
      !Number.isSafeInteger(input.qty) ||
      input.qty < 1 ||
      input.qty > 1000000
    )
      throw orderIntakeError(
        'ORDERS.INVALID_WITHDRAWAL',
        'VALIDATION',
        'A positive bounded withdrawal quantity is required.',
      );
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          input.warehouseId,
          input.productId,
          input.lotId,
          input.qty,
          input.addressVersion,
          ...(input.reason === undefined ? [] : [input.reason.trim()]),
        ]),
      )
      .digest('hex');
    return this.db
      .withOrcaContext(scope, async (tx) => {
        await this.authorize(tx, scope.tenantId);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.tenantId},0))`;
        const previous = await tx.idempotencyKey.findUnique({
          where: {
            tenantId_scope_key: {
              tenantId: scope.tenantId,
              scope: SCOPE,
              key: input.clientRequestId,
            },
          },
        });
        if (previous) {
          if (previous.requestHash !== hash)
            throw orderIntakeError(
              'ORDERS.IDEMPOTENCY_CONFLICT',
              'CONFLICT',
              'The request reference has different content.',
            );
          const result = previous.responseBody;
          if (
            !result ||
            typeof result !== 'object' ||
            Array.isArray(result) ||
            typeof result['orderId'] !== 'string'
          )
            throw new Error('Invalid saved withdrawal result');
          return {
            orderId: result['orderId'],
            status: 'VALIDATED' as const,
            replayed: true,
          };
        }
        const [gate] = await tx.$queryRaw<
          { eligible: boolean }[]
        >`SELECT public.orca_withdrawal_eligible(${scope.tenantId}::uuid) AS eligible`;
        if (!gate?.eligible)
          throw orderIntakeError(
            'ORDERS.WITHDRAWAL_BLOCKED',
            'BUSINESS_RULE',
            'Clear outstanding debt and confirm seller withdrawal eligibility.',
          );
        const address = await tx.sellerWithdrawalAddress.findUnique({
          where: { tenantId: scope.tenantId },
        });
        if (!address || address.version !== input.addressVersion)
          throw orderIntakeError(
            'ORDERS.STALE_VERSION',
            'CONFLICT',
            'Register or reload the seller return address.',
          );
        const [choice] = await this.choices(tx, scope.tenantId, input);
        if (!choice || choice.availableQty < input.qty)
          throw orderIntakeError(
            'ORDERS.WITHDRAWAL_STOCK_UNAVAILABLE',
            'BUSINESS_RULE',
            'The named warehouse and lot do not have enough eligible stock.',
          );
        const product = await tx.product.findFirst({
          where: { id: input.productId, tenantId: scope.tenantId },
          select: { declaredValue: true },
        });
        if (
          !product ||
          !product.declaredValue.isInteger() ||
          product.declaredValue.lt(0)
        )
          throw orderIntakeError(
            'ORDERS.INVALID_DECLARED_VALUE',
            'VALIDATION',
            'A nonnegative whole-VND catalog value is required.',
          );
        const value = product.declaredValue.mul(input.qty);
        if (value.gt('999999999999'))
          throw orderIntakeError(
            'ORDERS.AMOUNT_OUT_OF_RANGE',
            'VALIDATION',
            'Withdrawal value exceeds the supported range.',
          );
        const id = randomUUID();
        await tx.order.create({
          data: {
            id,
            tenantId: scope.tenantId,
            kind: 'WITHDRAWAL',
            sourceChannel: 'WITHDRAWAL',
            internalNote: input.reason?.trim(),
            externalOrderCode: `WD-${input.clientRequestId}`,
            requestedWarehouseId: input.warehouseId,
            requestedLotId: input.lotId,
            withdrawalAddressVersion: address.version,
            recipientName: address.recipientName,
            recipientPhone: address.recipientPhone,
            recipientAddress: address.address,
            toProvinceCode: address.provinceCode,
            toWardCode: address.wardCode,
            codAmount: '0',
            customerShippingFee: '0',
            shippingFeePayer: 'SENDER',
            totalAmount: value,
            declaredValue: value,
            status: 'VALIDATED',
            validatedAt: new Date(),
            addressNormalizedAt: new Date(),
          },
          select: { id: true },
        });
        await tx.orderItem.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId: scope.tenantId,
              orderId: id,
              productId: input.productId,
              qty: input.qty,
              unitPrice: product.declaredValue,
              skuSnapshot: choice.sku,
              productNameSnapshot: choice.productName,
              declaredCostSnapshotVnd: product.declaredValue.gt(0)
                ? product.declaredValue.toFixed(0)
                : null,
            },
          ],
        });
        await tx.orderStatusHistory.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId: scope.tenantId,
              orderId: id,
              toStatus: 'VALIDATED',
              actorScope: 'TENANT',
              changedBy: scope.sellerUserId,
              systemReference: input.clientRequestId,
              reason: 'WITHDRAWAL_REQUESTED',
            },
          ],
        });
        const result = { orderId: id, status: 'VALIDATED' as const };
        await tx.idempotencyKey.create({
          data: {
            tenantId: scope.tenantId,
            scope: SCOPE,
            key: input.clientRequestId,
            requestHash: hash,
            responseStatus: 202,
            responseBody: result,
            expiresAt: new Date('9999-12-31'),
          },
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId: scope.tenantId,
              aggregateType: 'order',
              aggregateId: id,
              type: 'order.validated',
              payload: { version: 1, tenantId: scope.tenantId, orderId: id },
            },
          ],
        });
        return result;
      })
      .then((res) => {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `withdrawal-created:${res.orderId}`,
            topic: 'withdrawal.created',
            tenantId: scope.tenantId,
            warehouseId: input.warehouseId,
            payload: {
              orderId: res.orderId,
              warehouseId: input.warehouseId,
              qty: input.qty,
            },
          })
          .catch(() => undefined);
        void this.realtime
          ?.publishWakeup('allocation_relay')
          .catch(() => undefined);
        return res;
      });
  }
  private choices(
    tx: Prisma.TransactionClient,
    seller: string,
    selected?: Pick<CreateWithdrawalDto, 'warehouseId' | 'productId' | 'lotId'>,
    cursor: string[] | null = null,
  ): Promise<WithdrawalChoice[]> {
    return tx.$queryRaw<WithdrawalChoice[]>`
      SELECT * FROM public.orca_withdrawal_choices(
        ${seller}::uuid,${selected?.warehouseId ?? null}::uuid,
        ${selected?.productId ?? null}::uuid,${selected?.lotId ?? null}::uuid,
        ${cursor?.[0] ?? null}::uuid,${cursor?.[1] ?? null}::uuid,${cursor?.[2] ?? null}::uuid)
    `;
  }
}
