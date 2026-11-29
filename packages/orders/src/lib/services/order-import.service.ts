import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';

import { ApplicationError } from '@orca/shared';
import {
  CatalogService,
  PRODUCT_SKU_MAX_LENGTH,
  OrderLocationsService,
  matchOrderLocations,
} from '@orca/catalog';

import type { ExcelShipPolicy } from '../domain/excel-ship-policy';
import type {
  OrderIntakeInput,
  OrderSellerPrincipal,
} from '../domain/order-intake.types';
import { orderIntakeError } from '../domain/order-intake.errors';
import { validateOrderMoney } from '../domain/order-money';
import {
  fieldIssue,
  type OrderImportIssue,
} from '../domain/order-import-issues';
import { readOrderWorkbook } from '../domain/order-workbook';
import { simpleOrderTemplate } from '../domain/simple-order-workbook';
import {
  friendlyOrderTemplate,
  sellerSheetTemplate,
} from '../domain/friendly-order-workbook';
import { IngestOrderDto } from '../dto/ingest-order.dto';
import { OrdersService } from './orders.service';

export interface OrderImportRowResult {
  excelShipPolicy?: ExcelShipPolicy;
  goodsDueVnd?: string;
  finalOrderCodVnd?: string | null;
  existing?: boolean;
  issues?: readonly OrderImportIssue[];
  row: number;
  rowId: string;
  status: 'ACCEPTED' | 'REJECTED' | 'READY';
  externalOrderCode?: string;
  excelRows?: readonly number[];
  orderId?: string;
  code?: string;
  fields?: readonly string[];
}
export interface OrderImportResult {
  items: OrderImportRowResult[];
  accepted: number;
  rejected: number;
  ready?: number;
}

function validationFields(errors: readonly ValidationError[]): string[] {
  return [
    ...new Set(
      errors.flatMap((error) =>
        error.children?.length
          ? validationFields(error.children)
          : [error.property],
      ),
    ),
  ];
}

function errorIssues(details: unknown): OrderImportIssue[] {
  if (
    !details ||
    typeof details !== 'object' ||
    !('reason' in details) ||
    details.reason !== 'MAX_AMOUNT' ||
    !('field' in details) ||
    typeof details.field !== 'string' ||
    !('amount' in details) ||
    typeof details.amount !== 'string' ||
    !('maximum' in details) ||
    typeof details.maximum !== 'string'
  )
    return [];
  return [
    {
      field: details.field,
      reason: 'MAX_AMOUNT',
      amount: details.amount,
      maximum: details.maximum,
    },
  ];
}

@Injectable()
export class OrderImportService {
  constructor(
    private readonly orders: OrdersService,
    private readonly catalog: CatalogService,
    private readonly directory: OrderLocationsService,
  ) {}

  async template(
    context: OrderSellerPrincipal,
    sheet = false,
    detailed = false,
  ): Promise<{ fileName: string; contentBase64: string }> {
    const [products, locations] = await Promise.all([
      this.catalog.orderTemplateProducts(context),
      this.directory.list(context),
    ]);
    if (detailed)
      return sheet
        ? sellerSheetTemplate({ products, locations })
        : friendlyOrderTemplate({ products, locations }, true);
    return simpleOrderTemplate(
      {
        products,
        locations,
      },
      sheet,
    );
  }

  locations(context: OrderSellerPrincipal) {
    return this.directory.list(context);
  }

  async import(
    context: OrderSellerPrincipal,
    bytes: Buffer,
    preview = false,
  ): Promise<OrderImportResult> {
    const rows = await readOrderWorkbook(bytes);
    const locations = rows.some((row) => row.format === 'friendly')
      ? await this.directory.list(context)
      : [];
    const result: OrderImportRowResult[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const metadata =
        row.format === 'friendly'
          ? {
              externalOrderCode: (row.payload as Record<string, unknown>)[
                'externalOrderCode'
              ] as string,
              excelRows: row.excelRows,
            }
          : {};
      if (
        !/^[A-Za-z0-9._-]{1,128}$/.test(row.rowId) ||
        seen.has(row.rowId) ||
        row.invalidFields.length
      ) {
        result.push({
          ...metadata,
          row: row.row,
          rowId: row.rowId,
          status: 'REJECTED',
          code: 'ORDERS.INVALID_IMPORT_ROW',
          fields: [
            ...row.invalidFields,
            ...(!/^[A-Za-z0-9._-]{1,128}$/.test(row.rowId) ||
            seen.has(row.rowId)
              ? ['rowId']
              : []),
          ],
          issues: [
            ...(row.issues ?? []),
            ...row.invalidFields
              .filter(
                (field) =>
                  !row.issues?.some(
                    (issue) =>
                      issue.field === field || field === 'paymentBreakdown',
                  ),
              )
              .map(fieldIssue),
          ],
        });
        continue;
      }
      seen.add(row.rowId);
      // Stable across file names, row order and retries; different content with the same row ID conflicts.
      const key = `excel.${createHash('sha256').update(row.rowId).digest('hex')}`;
      try {
        let payload = row.payload;
        if (row.format === 'friendly') {
          const input = payload as Record<string, unknown>;
          const provinces = matchOrderLocations(
            locations.filter((l) => l.type === 'PROVINCE'),
            String(input['toProvinceCode'] ?? ''),
          );
          const wards = matchOrderLocations(
            locations.filter(
              (l) => l.type === 'WARD' && l.parentCode === provinces[0]?.code,
            ),
            String(input['toWardCode'] ?? ''),
          );
          if (provinces.length !== 1 || wards.length !== 1)
            throw orderIntakeError(
              'ORDERS.INVALID_ADDRESS',
              'VALIDATION',
              'Choose a province and its ward from the directory.',
            );
          payload = {
            ...input,
            toProvinceCode: provinces[0]?.code,
            toWardCode: wards[0]?.code,
          };
        }
        const dto = plainToInstance(
          IngestOrderDto,
          await this.resolveProducts(context, payload),
        );
        const errors = await validate(dto, {
          whitelist: true,
          forbidNonWhitelisted: true,
        });
        if (errors.length) {
          result.push({
            ...metadata,
            row: row.row,
            rowId: row.rowId,
            status: 'REJECTED',
            code: 'VALIDATION.INVALID_REQUEST',
            fields: validationFields(errors),
            issues: validationFields(errors).map(fieldIssue),
          });
          continue;
        }
        // The whitelisted order DTO is shared with the channel API. Append only
        // the policy parsed from the detailed Excel columns, outside the DTO.
        const input: OrderIntakeInput = row.excelShipPolicy
          ? { ...dto, excelShipPolicy: row.excelShipPolicy }
          : dto;
        validateOrderMoney(input);
        const collection = row.excelShipPolicy
          ? {
              excelShipPolicy: row.excelShipPolicy,
              goodsDueVnd: input.codAmount,
              finalOrderCodVnd:
                row.excelShipPolicy.mode === 'CUSTOMER_CARRIER_QUOTE'
                  ? null
                  : (
                      BigInt(input.codAmount) +
                      BigInt(input.customerShippingFee)
                    ).toString(),
            }
          : {};
        if (preview) {
          const existing = await this.orders.findReplay(context, key, input);
          result.push({
            ...metadata,
            ...collection,
            row: row.row,
            rowId: row.rowId,
            status: existing ? 'ACCEPTED' : 'READY',
            ...(existing ? { existing: true, orderId: existing.orderId } : {}),
          });
          continue;
        }
        const accepted = await this.orders.ingest(context, key, input);
        result.push({
          ...metadata,
          ...collection,
          row: row.row,
          rowId: row.rowId,
          status: 'ACCEPTED',
          orderId: accepted.orderId,
          ...(accepted.replayed ? { existing: true } : {}),
        });
      } catch (error) {
        if (
          !(error instanceof ApplicationError) ||
          error.category === 'UNEXPECTED' ||
          error.retryable
        )
          throw error;
        result.push({
          ...metadata,
          row: row.row,
          rowId: row.rowId,
          status: 'REJECTED',
          code: error.code,
          ...(errorIssues(error.details).length
            ? { issues: errorIssues(error.details) }
            : {}),
          ...(error.code === 'ORDERS.INVALID_ADDRESS'
            ? { fields: ['toProvinceCode', 'toWardCode'] }
            : {}),
          ...(['ORDERS.INVALID_PRODUCT', 'ORDERS.INVALID_IMPORT_ROW'].includes(
            error.code,
          )
            ? { fields: ['items'] }
            : {}),
        });
      }
    }
    return {
      items: result,
      accepted: result.filter((row) => row.status === 'ACCEPTED').length,
      rejected: result.filter((row) => row.status === 'REJECTED').length,
      ...(preview
        ? { ready: result.filter((row) => row.status === 'READY').length }
        : {}),
    };
  }

  private async resolveProducts(
    context: OrderSellerPrincipal,
    payload: unknown,
  ): Promise<unknown> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return payload;
    const source = payload as Record<string, unknown>;
    const items = source['items'];
    if (!Array.isArray(items)) return payload;
    const skuItems = items.filter(
      (item): item is Record<string, unknown> =>
        item !== null &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        'sku' in item,
    );
    if (!skuItems.length) return payload; // Existing UUID-based workbooks remain compatible.
    if (
      items.length > 100 ||
      skuItems.some(
        (item) =>
          typeof item['sku'] !== 'string' ||
          !item['sku'].trim() ||
          item['sku'].trim().length > PRODUCT_SKU_MAX_LENGTH ||
          Object.keys(item).some(
            (key) => !['sku', 'qty', 'unitPrice'].includes(key),
          ),
      )
    ) {
      throw orderIntakeError(
        'ORDERS.INVALID_IMPORT_ROW',
        'VALIDATION',
        'Use a SKU code, quantity and unit price for each item.',
      );
    }
    const skus = [
      ...new Set(skuItems.map((item) => (item['sku'] as string).trim())),
    ];
    const products = await this.catalog.resolveOrderSkus(context, skus);
    const ids = new Map(products.map((product) => [product.sku, product.id]));
    if (skus.some((sku) => !ids.has(sku))) {
      throw orderIntakeError(
        'ORDERS.INVALID_PRODUCT',
        'VALIDATION',
        'One or more products are unavailable in this seller catalog.',
      );
    }
    return {
      ...source,
      items: items.map((item: unknown) => {
        if (
          !item ||
          typeof item !== 'object' ||
          Array.isArray(item) ||
          !('sku' in item)
        )
          return item;
        const line = item as Record<string, unknown>;
        return {
          productId: ids.get((line['sku'] as string).trim()),
          qty: line['qty'],
          unitPrice: line['unitPrice'],
        };
      }),
    };
  }
}
