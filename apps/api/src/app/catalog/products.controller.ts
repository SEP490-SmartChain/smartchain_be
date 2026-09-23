import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

import {
  CatalogService,
  ProductListQueryDto,
  UpdateProductDto,
  type Product,
  type ProductPage,
} from '@smartchain/catalog';
import { CurrentUser, RequireRoles, type AuthPrincipal } from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class ProductDto implements Product {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() name!: string;
  @ApiProperty() weightG!: number;
  @ApiProperty() lengthCm!: string;
  @ApiProperty() widthCm!: string;
  @ApiProperty() heightCm!: string;
  @ApiProperty() declaredValue!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
}

/**
 * Chỉ TENANT_ADMIN/DISPATCHER mới qua được `@RequireRoles` bên dưới, và hai
 * role workspace này luôn gắn với một tenant — nhánh `null` không thể xảy ra
 * trong thực tế, nhưng vẫn kiểm tra tường minh thay vì ép kiểu `as string`.
 */
function requireTenantId(actor: AuthPrincipal): string {
  if (actor.tenantId === null) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.FORBIDDEN',
      message: 'A tenant workspace is required.',
      messageKey: 'common.forbidden',
    });
  }
  return actor.tenantId;
}

@ApiTags('catalog')
@ApiBearerAuth()
@RequireRoles('TENANT_ADMIN', 'DISPATCHER')
@ApiErrorEnvelope(400, 'Validation failed')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Tenant Admin or Dispatcher access is required')
@Controller('v1/catalog/products')
export class ProductsController {
  constructor(private readonly catalog: CatalogService) {}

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

  /** SRS Report 3 §3.9.1 (FE-21): chỉ Tenant Admin được sửa SKU. */
  @Patch(':id')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN')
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
