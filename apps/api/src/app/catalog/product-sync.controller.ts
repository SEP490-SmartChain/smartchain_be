import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  ApiOperation,
  ApiProperty,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';

import {
  CatalogService,
  SyncProductsDto,
  type ProductSyncItemResult,
  type ProductSyncResult,
  type ProductSyncStatus,
} from '@smartchain/catalog';
import {
  ApiKeyRoute,
  CurrentApiClient,
  type ApiKeyPrincipal,
} from '@smartchain/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { API_KEY_SECURITY } from '../common/openapi/swagger';

const SYNC_STATUSES: readonly ProductSyncStatus[] = [
  'CREATED',
  'UPDATED',
  'UNCHANGED',
];

class ProductSyncItemResultDto implements ProductSyncItemResult {
  @ApiProperty({ example: 'SKU-ELEC-001' }) sku!: string;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: SYNC_STATUSES }) status!: ProductSyncStatus;
}

class ProductSyncResultDto implements ProductSyncResult {
  @ApiProperty() created!: number;
  @ApiProperty() updated!: number;
  @ApiProperty({
    description: 'SKUs whose data already matched; their updatedAt is kept',
  })
  unchanged!: number;
  @ApiProperty({
    type: [ProductSyncItemResultDto],
    description: 'One outcome per SKU, in request order',
  })
  items!: ProductSyncItemResultDto[];
}

/**
 * SRS Report 3 FE-23 (Sync SKU Catalog): Sales Channel System (ERP/POS/
 * e-commerce) upsert danh mục SKU theo mã. Xác thực bằng API key, tenant lấy
 * từ key — body không được chỉ định tenant.
 */
@ApiTags('ingest')
@ApiSecurity(API_KEY_SECURITY)
@ApiKeyRoute('catalog:write')
@ApiErrorEnvelope(400, 'Validation failed; no SKU in the batch was written')
@ApiErrorEnvelope(401, 'A valid X-Api-Key header is required')
@ApiErrorEnvelope(
  403,
  'The API key lacks catalog:write or the workspace is suspended',
)
@ApiErrorEnvelope(413, 'The request body exceeds the JSON size limit')
@ApiErrorEnvelope(
  429,
  'The workspace sync quota is spent; retry after the Retry-After seconds',
)
@ApiErrorEnvelope(503, 'Sync is temporarily unavailable; retry later')
@Controller('v1/ingest/products')
export class ProductSyncController {
  constructor(private readonly catalog: CatalogService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Create or update a batch of SKUs by SKU code',
    description:
      'All-or-nothing: an invalid SKU rejects the whole batch. Optional flags that are omitted keep their stored value.',
  })
  @ApiOkEnvelope(ProductSyncResultDto, { description: 'Per-SKU outcome' })
  sync(
    @CurrentApiClient() client: ApiKeyPrincipal,
    @Body() dto: SyncProductsDto,
  ): Promise<ProductSyncResult> {
    return this.catalog.syncProducts(client.tenantId, dto.items);
  }
}
