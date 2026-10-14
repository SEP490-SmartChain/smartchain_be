import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  matchOrderLocations,
  OrderLocationsService,
} from '@smartchain/catalog';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IngestOrderDto } from '../dto/ingest-order.dto';
import type { FriendlyChannelOrderDto } from '../dto/friendly-channel-order.dto';
import { orderIntakeError } from '../domain/order-intake.errors';
import { OrdersService } from './orders.service';

@Injectable()
export class ChannelOrderEntryService {
  constructor(
    private readonly directory: OrderLocationsService,
    private readonly orders: OrdersService,
  ) {}
  options(client: { tenantId: string; apiKeyId: string }) {
    return this.directory.channelOptions(client);
  }
  async create(
    client: { tenantId: string; apiKeyId: string },
    key: string | undefined,
    input: FriendlyChannelOrderDto,
  ) {
    if (!key || !/^[A-Za-z0-9._-]{1,128}$/.test(key))
      throw orderIntakeError(
        'ORDERS.INVALID_IDEMPOTENCY_KEY',
        'VALIDATION',
        'Preserve the operation reference.',
      );
    const { products, locations } = await this.directory.channelOptions(
      client,
      input.items.map((item) => item.sku.trim()),
    );
    const provinces = matchOrderLocations(
      locations.filter((l) => l.type === 'PROVINCE'),
      input.provinceName,
    );
    const wards = matchOrderLocations(
      locations.filter(
        (l) => l.type === 'WARD' && l.parentCode === provinces[0]?.code,
      ),
      input.wardName,
    );
    if (provinces.length !== 1 || wards.length !== 1)
      throw orderIntakeError(
        'ORDERS.INVALID_ADDRESS',
        'VALIDATION',
        'Choose a province and its ward.',
      );
    const ids = new Map(products.map((product) => [product.sku, product.id]));
    if (input.items.some((item) => !ids.has(item.sku.trim())))
      throw orderIntakeError(
        'ORDERS.INVALID_PRODUCT',
        'VALIDATION',
        'Select products from the authenticated seller catalog.',
      );
    const {
      provinceName: unusedProvince,
      wardName: unusedWard,
      ...base
    } = input;
    void unusedProvince;
    void unusedWard;
    const payload = plainToInstance(IngestOrderDto, {
      ...base,
      externalOrderCode:
        input.externalOrderCode?.trim() ||
        `ORCA-${createHash('sha256').update(key).digest('hex').slice(0, 12).toUpperCase()}`,
      toProvinceCode: provinces[0]?.code,
      toWardCode: wards[0]?.code,
      items: input.items.map((item) => ({
        productId: ids.get(item.sku.trim()),
        qty: item.qty,
        unitPrice: item.unitPrice,
      })),
    });
    if (
      (await validate(payload, { whitelist: true, forbidNonWhitelisted: true }))
        .length
    )
      throw orderIntakeError(
        'VALIDATION.INVALID_REQUEST',
        'VALIDATION',
        'Check the order fields.',
      );
    return this.orders.ingest(client, key, payload);
  }
}
