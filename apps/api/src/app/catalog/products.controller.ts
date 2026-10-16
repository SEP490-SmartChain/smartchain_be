import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';

import {
  DeactivateProductDto,
  type ProductOutstandingWork,
  type ProductDeactivationResult,
  CatalogService,
  ProductListQueryDto,
  UpdateProductDto,
  type Product,
  type ProductPage,
  CreateProductDto,
  ConfigureProductDto,
  ImportProductsDto,
  type ProductImportResult,
} from '@orca/catalog';
import {
  CurrentUser,
  RequireRoles,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';

import { requireTenantId } from '../common/http/require-tenant-id';
import {
  ApiErrorEnvelope,
  ApiCreatedEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class ProductOutstandingDto {
  @ApiProperty() stockUnits!: number;
  @ApiProperty() openOrders!: number;
}
class ProductImportRowDto {
  @ApiProperty() row!: number;
  @ApiProperty({ nullable: true }) sku!: string | null;
  @ApiProperty({ enum: ['CREATED', 'UNCHANGED', 'INVALID', 'DUPLICATE'] })
  status!: string;
  @ApiPropertyOptional({ format: 'uuid' }) id?: string;
  @ApiPropertyOptional({ type: [String] }) fields?: string[];
}

class ProductImportResponseDto {
  @ApiProperty({ type: [ProductImportRowDto] }) items!: ProductImportRowDto[];
  @ApiProperty() created!: number;
  @ApiProperty() unchanged!: number;
  @ApiProperty() rejected!: number;
}

class ProductDto implements Product {
  @ApiPropertyOptional({ nullable: true }) barcode?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Exact whole VND' })
  declaredCostVnd?: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() name!: string;
  @ApiProperty() weightG!: number;
  @ApiProperty() lengthCm!: string;
  @ApiProperty() widthCm!: string;
  @ApiProperty() heightCm!: string;
  @ApiProperty() declaredValue!: string;
  @ApiProperty() isActive!: boolean;
  @ApiPropertyOptional() trackLot?: boolean;
  @ApiPropertyOptional() trackExpiry?: boolean;
  @ApiPropertyOptional() manufactureRequired?: boolean;
  @ApiPropertyOptional({ nullable: true }) shelfLifeDays?: number | null;
  @ApiPropertyOptional() minInboundShelfLifePct?: string;
  @ApiPropertyOptional() minOutboundDays?: number;
  @ApiPropertyOptional() nearExpiryDays?: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}

class ProductDeactivationResponseDto {
  @ApiProperty({ type: () => ProductDto }) product!: ProductDto;
  @ApiProperty({ type: ProductOutstandingDto })
  outstanding!: ProductOutstandingDto;
}

@ApiTags('catalog')
@ApiBearerAuth()
@RequireRoles('SELLER_OWNER')
@RequireOrcaAction('catalog.read')
@ApiErrorEnvelope(400, 'Validation failed')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Seller Owner access is required')
@Controller('v1/catalog/products')
export class ProductsController {
  constructor(private readonly catalog: CatalogService) {}

  @Get(':id/deactivation-summary')
  @ApiOperation({
    summary:
      'Review outstanding stock and orders before deactivating a SKU (UC-28)',
  })
  @ApiOkEnvelope(ProductOutstandingDto)
  @ApiErrorEnvelope(404, 'SKU not found')
  outstanding(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<ProductOutstandingWork> {
    return this.catalog.productOutstanding(
      orcaDatabaseContext(actor, 'catalog.read'),
      id,
    );
  }
  @Post(':id/deactivate')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Deactivate SKU for new ASN/orders, retaining outstanding work and history (UC-28)',
  })
  @ApiOkEnvelope(ProductDeactivationResponseDto)
  @ApiErrorEnvelope(404, 'SKU not found')
  @ApiErrorEnvelope(409, 'SKU changed since review')
  deactivate(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: DeactivateProductDto,
  ): Promise<ProductDeactivationResult> {
    return this.catalog.deactivateProduct(
      orcaDatabaseContext(actor, 'catalog.update'),
      id,
      dto,
    );
  }

  @Post()
  @ApiOperation({ summary: 'Create a seller SKU (UC-26)' })
  @ApiCreatedEnvelope(ProductDto, 'Created seller SKU')
  @ApiErrorEnvelope(409, 'SKU already exists')
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: CreateProductDto,
  ): Promise<Product> {
    return this.catalog.createProduct(requireTenantId(actor), dto);
  }

  @Post('import')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Import Excel SKU rows with per-row validation and safe retries (UC-30)',
  })
  @ApiOkEnvelope(ProductImportResponseDto)
  import(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: ImportProductsDto,
  ): Promise<ProductImportResult> {
    return this.catalog.importProducts(requireTenantId(actor), dto.items);
  }

  @Patch(':id/configuration')
  @ApiOperation({
    summary:
      'Configure lot, expiry and shelf life without changing existing stock (UC-29)',
  })
  @ApiOkEnvelope(ProductDto)
  @ApiErrorEnvelope(404, 'SKU not found')
  @ApiErrorEnvelope(409, 'SKU was modified by another session')
  configure(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: ConfigureProductDto,
  ): Promise<Product> {
    return this.catalog.configureProduct(requireTenantId(actor), id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List products in the current workspace' })
  @ApiPaginatedEnvelope(
    ProductDto,
    'Products in the authenticated tenant workspace',
  )
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: ProductListQueryDto,
  ): Promise<ProductPage> {
    return this.catalog.listProducts(requireTenantId(actor), query);
  }

  /** SRS Report 3 §3.9.1 (FE-21): chỉ Seller Owner được sửa SKU. */
  @Patch(':id')
  @HttpCode(200)
  @RequireRoles('SELLER_OWNER')
  @RequireOrcaAction('catalog.read')
  @ApiOperation({
    summary: 'Update SKU dimensions, weight, declared value and status',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkEnvelope(ProductDto, { description: 'Updated product' })
  @ApiErrorEnvelope(404, 'Product not found in this workspace')
  @ApiErrorEnvelope(409, 'Product was modified by another session')
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateProductDto,
  ): Promise<Product> {
    return this.catalog.updateProduct(requireTenantId(actor), id, dto);
  }
}
