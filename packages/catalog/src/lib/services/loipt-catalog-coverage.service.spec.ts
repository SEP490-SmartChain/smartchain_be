import 'reflect-metadata';
import type { Product } from '../domain/product.types';
import { plainToInstance } from 'class-transformer';
import {
  CreateProductDto,
  ConfigureProductDto,
} from '../dto/create-product.dto';

import type { UpdateProductDto } from '../dto/update-product.dto';
import { ProductSyncRateLimiter } from '../ports/product-sync-rate-limiter.port';
import { ProductRepository } from '../repositories/product.repository';
import { CatalogService } from './catalog.service';

const tenantId = '00000000-0000-4000-8000-000000000002';

const product: Product = {
  id: '00000000-0000-4000-8000-000000000010',
  sku: 'SKU-001',
  name: 'Sample Product',
  weightG: 500,
  lengthCm: '10.5',
  widthCm: '5.25',
  heightCm: '3',
  declaredValue: '120000',
  isActive: true,
  createdAt: new Date('2026-09-01T02:00:00.000Z'),
  updatedAt: new Date('2026-09-02T02:00:00.000Z'),
};

function updateDto(
  overrides: Partial<UpdateProductDto> = {},
): UpdateProductDto {
  return {
    name: 'Sample Product v2',
    weightG: 750,
    lengthCm: 20.5,
    widthCm: 10,
    heightCm: 8.25,
    declaredValue: 150000,
    isActive: false,
    expectedUpdatedAt: new Date('2026-09-02T02:00:00.000Z'),
    ...overrides,
  };
}

function harness() {
  const repository: jest.Mocked<ProductRepository> = {
    orderOptions: jest.fn(),
    resolveSkus: jest.fn(),
    outstanding: jest.fn(),
    deactivate: jest.fn(),
    create: jest.fn(),
    configure: jest.fn(),
    list: jest.fn(),
    update: jest.fn(),
    syncBatch: jest.fn(),
  };
  const syncRateLimiter: jest.Mocked<ProductSyncRateLimiter> = {
    consume: jest
      .fn()
      .mockResolvedValue({ isAllowed: true, retryAfterSeconds: 60 }),
  };
  return {
    repository,
    syncRateLimiter,
    service: new CatalogService(repository, syncRateLimiter),
  };
}

const row = {
  sku: 'NEW-SKU',
  name: 'New SKU',
  weightG: 500,
  lengthCm: 10,
  widthCm: 5,
  heightCm: 2,
  declaredValue: 1000,
};
const create = (overrides: Record<string, unknown> = {}) =>
  plainToInstance(CreateProductDto, { ...row, ...overrides });
const configure = (overrides: Record<string, unknown> = {}) =>
  plainToInstance(ConfigureProductDto, {
    trackLot: true,
    trackExpiry: false,
    manufactureRequired: false,
    shelfLifeDays: null,
    minInboundShelfLifePct: 50,
    minOutboundDays: 7,
    nearExpiryDays: 30,
    expectedUpdatedAt: product.updatedAt,
    ...overrides,
  });
it('FE-07.01 UTC0005: Create DTO explicitly disables lot/expiry tracking and includes exact barcode/cost text.', async () => {
  const h = harness(),
    dto = Object.freeze(
      create({
        trackLot: false,
        trackExpiry: false,
        manufactureRequired: false,
        barcode: '00123',
        declaredCostVnd: '99999999999999999999',
      }),
    );
  h.repository.create.mockResolvedValue({ status: 'CREATED', product });
  await expect(h.service.createProduct(tenantId, dto)).resolves.toBe(product);
  expect(h.repository.create).toHaveBeenCalledWith(tenantId, dto);
  expect(dto.trackLot).toBe(false);
  expect(dto.declaredCostVnd).toBe('99999999999999999999');
});
it('FE-07.01 UTC0006: Create repository rejects with an outage.', async () => {
  const h = harness(),
    error = new Error('Synthetic product create outage');
  h.repository.create.mockRejectedValue(error);
  await expect(h.service.createProduct(tenantId, create())).rejects.toBe(error);
  expect(h.repository.create).toHaveBeenCalledTimes(1);
  expect(h.repository.update).not.toHaveBeenCalled();
  expect(h.repository.syncBatch).not.toHaveBeenCalled();
});
it('FE-23.01 UTC0005: Service import receives an empty array.', async () => {
  const h = harness();
  await expect(h.service.importProducts(tenantId, [])).resolves.toEqual({
    created: 0,
    unchanged: 0,
    rejected: 0,
    items: [],
  });
  expect(h.repository.create).not.toHaveBeenCalled();
});
it('FE-23.01 UTC0006: Import rows contain a string, an array and expiry tracking without lot tracking.', async () => {
  const h = harness();
  await expect(
    h.service.importProducts(tenantId, [
      'bad',
      [],
      { ...row, trackLot: false, trackExpiry: true },
    ]),
  ).resolves.toEqual({
    created: 0,
    unchanged: 0,
    rejected: 3,
    items: [
      { row: 2, sku: null, status: 'INVALID', fields: ['row'] },
      { row: 3, sku: null, status: 'INVALID', fields: ['row'] },
      { row: 4, sku: row.sku, status: 'INVALID', fields: ['trackLot'] },
    ],
  });
  expect(h.repository.create).not.toHaveBeenCalled();
});
it('FE-23.01 UTC0007: Three valid rows yield CREATED, UNCHANGED and DUPLICATE repository outcomes.', async () => {
  const h = harness();
  h.repository.create
    .mockResolvedValueOnce({ status: 'CREATED', product })
    .mockResolvedValueOnce({ status: 'UNCHANGED', product })
    .mockResolvedValueOnce({ status: 'DUPLICATE', product });
  const result = await h.service.importProducts(
    tenantId,
    ['A', 'B', 'C'].map((sku) => ({ ...row, sku })),
  );
  expect(result).toEqual({
    created: 1,
    unchanged: 1,
    rejected: 1,
    items: [
      { row: 2, sku: 'A', status: 'CREATED', id: product.id },
      { row: 3, sku: 'B', status: 'UNCHANGED', id: product.id },
      { row: 4, sku: 'C', status: 'DUPLICATE', fields: ['sku'] },
    ],
  });
  expect(h.repository.create).toHaveBeenCalledTimes(3);
});
it('FE-23.01 UTC0008: First import repository call rejects.', async () => {
  const h = harness(),
    error = new Error('Synthetic import outage');
  h.repository.create.mockRejectedValue(error);
  await expect(
    h.service.importProducts(tenantId, [row, { ...row, sku: 'NEXT' }]),
  ).rejects.toBe(error);
  expect(h.repository.create).toHaveBeenCalledTimes(1);
});
it('FE-23.02 UTC0005: Tracking is disabled, shelf life=null and day/percentage thresholds are zero.', async () => {
  const h = harness(),
    dto = Object.freeze(
      configure({
        trackLot: false,
        trackExpiry: false,
        manufactureRequired: false,
        shelfLifeDays: null,
        minInboundShelfLifePct: 0,
        minOutboundDays: 0,
        nearExpiryDays: 0,
      }),
    );
  h.repository.configure.mockResolvedValue({ status: 'UPDATED', product });
  await expect(
    h.service.configureProduct(tenantId, product.id, dto),
  ).resolves.toBe(product);
  expect(h.repository.configure).toHaveBeenCalledWith(
    tenantId,
    product.id,
    product.updatedAt,
    {
      trackLot: false,
      trackExpiry: false,
      manufactureRequired: false,
      shelfLifeDays: null,
      minInboundShelfLifePct: 0,
      minOutboundDays: 0,
      nearExpiryDays: 0,
    },
  );
  expect(dto.expectedUpdatedAt).toEqual(product.updatedAt);
});
it('FE-23.02 UTC0006: Configuration repository rejects with an outage.', async () => {
  const h = harness(),
    error = new Error('Synthetic configuration outage');
  h.repository.configure.mockRejectedValue(error);
  await expect(
    h.service.configureProduct(tenantId, product.id, configure()),
  ).rejects.toBe(error);
  expect(h.repository.update).not.toHaveBeenCalled();
  expect(h.repository.syncBatch).not.toHaveBeenCalled();
});
it('FE-23.05 UTC0005: Update explicitly clears barcode and declaredCostVnd using null.', async () => {
  const h = harness(),
    dto = Object.freeze(updateDto({ barcode: null, declaredCostVnd: null }));
  h.repository.update.mockResolvedValue({ status: 'UPDATED', product });
  await h.service.updateProduct(tenantId, product.id, dto);
  expect(h.repository.update.mock.calls[0]?.[1].changes).toMatchObject({
    barcode: null,
    declaredCostVnd: null,
  });
  expect(dto.barcode).toBeNull();
});
it('FE-23.05 UTC0006: Barcode has leading zeros and declaredCostVnd is a 20-digit string.', async () => {
  const h = harness(),
    dto = updateDto({
      barcode: '0000123',
      declaredCostVnd: '99999999999999999999',
    });
  h.repository.update.mockResolvedValue({ status: 'UPDATED', product });
  await h.service.updateProduct(tenantId, product.id, dto);
  expect(h.repository.update.mock.calls[0]?.[1].changes).toMatchObject({
    barcode: '0000123',
    declaredCostVnd: '99999999999999999999',
  });
});
it('FE-23.05 UTC0007: Update repository rejects with an outage.', async () => {
  const h = harness(),
    error = new Error('Synthetic update outage');
  h.repository.update.mockRejectedValue(error);
  await expect(
    h.service.updateProduct(tenantId, product.id, updateDto()),
  ).rejects.toBe(error);
  expect(h.repository.update).toHaveBeenCalledTimes(1);
  expect(h.repository.create).not.toHaveBeenCalled();
  expect(h.repository.syncBatch).not.toHaveBeenCalled();
});
