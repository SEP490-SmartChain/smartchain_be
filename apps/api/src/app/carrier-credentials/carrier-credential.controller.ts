import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import {
  CarrierCredentialResponseDto,
  CarrierCredentialService,
  carrierCredentialTenantRequired,
  CarrierSummaryDto,
  CreateCarrierCredentialDto,
  ListCarrierCredentialsQueryDto,
  PingTestResultDto,
  UpdateCarrierCredentialDto,
} from '@smartchain/catalog';
import { CurrentUser, RequireRoles, type AuthPrincipal } from '@smartchain/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('carrier-credentials')
@Controller('v1/carrier-credentials')
@ApiBearerAuth()
@ApiErrorEnvelope(400, 'Dữ liệu yêu cầu không hợp lệ')
@ApiErrorEnvelope(401, 'Yêu cầu đăng nhập')
@ApiErrorEnvelope(403, 'Không có quyền truy cập')
@ApiErrorEnvelope(404, 'Không tìm thấy cấu hình hãng vận chuyển')
export class CarrierCredentialController {
  constructor(private readonly service: CarrierCredentialService) {}

  /**
   * Task 1-16: Nhập API Key Hãng vận chuyển (BUC-16)
   */
  @Post()
  @HttpCode(201)
  @RequireRoles('TENANT_ADMIN')
  @ApiOperation({
    summary: 'Nhập API Key Hãng vận chuyển (Task 1-16 / BUC-16)',
    description:
      'Thêm mới kết nối với hãng vận chuyển (GHTK, GHN, Viettel Post...). ' +
      'Key được mã hóa AES-256-GCM at-rest. Chỉ trả về chuỗi che masked preview.',
  })
  @ApiCreatedEnvelope(
    CarrierCredentialResponseDto,
    'Cấu hình hãng được tạo thành công',
  )
  @ApiErrorEnvelope(
    409,
    'Hãng vận chuyển đã được cấu hình trong môi trường đã chọn',
  )
  async create(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: CreateCarrierCredentialDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CarrierCredentialResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    const tenantId = this.requireTenantId(user);
    return this.service.create(tenantId, dto);
  }

  /**
   * Danh sách cấu hình hãng vận chuyển của Tenant
   */
  @Get()
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER', 'ACCOUNTANT')
  @ApiOperation({
    summary: 'Danh sách cấu hình hãng vận chuyển của Tenant',
    description:
      'Lấy danh sách các hãng đã kết nối của tenant hiện tại. ' +
      'Plaintext key không bao giờ xuất hiện trong kết quả trả về.',
  })
  @ApiOkEnvelope(CarrierCredentialResponseDto, {
    isArray: true,
    description: 'Danh sách cấu hình hãng vận chuyển',
  })
  async findAll(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: ListCarrierCredentialsQueryDto,
  ): Promise<readonly CarrierCredentialResponseDto[]> {
    const tenantId = this.requireTenantId(user);
    return this.service.findAll(tenantId, query);
  }

  /**
   * Danh mục hãng vận chuyển hệ thống hỗ trợ
   */
  @Get('carriers')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER', 'ACCOUNTANT')
  @ApiOperation({
    summary: 'Danh sách hãng vận chuyển hệ thống hỗ trợ',
    description:
      'Lấy danh mục các hãng vận chuyển (GHTK, GHN, Viettel Post...) để hiển thị chọn lựa.',
  })
  @ApiOkEnvelope(CarrierSummaryDto, {
    isArray: true,
    description: 'Danh mục các hãng vận chuyển',
  })
  async getActiveCarriers(): Promise<readonly CarrierSummaryDto[]> {
    return this.service.getActiveCarriers();
  }

  /**
   * Xem chi tiết 1 cấu hình hãng vận chuyển
   */
  @Get(':id')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN', 'DISPATCHER', 'ACCOUNTANT')
  @ApiOperation({
    summary: 'Xem chi tiết cấu hình hãng vận chuyển',
    description:
      'Lấy thông tin cấu hình theo ID (chỉ hiển thị masked preview).',
  })
  @ApiOkEnvelope(CarrierCredentialResponseDto, {
    description: 'Chi tiết cấu hình hãng vận chuyển',
  })
  async findOne(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<CarrierCredentialResponseDto> {
    const tenantId = this.requireTenantId(user);
    return this.service.findById(tenantId, id);
  }

  /**
   * Task 1-17: Cập nhật API Key (BUC-17)
   */
  @Patch(':id')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN')
  @ApiOperation({
    summary: 'Cập nhật API Key hãng vận chuyển (Task 1-17 / BUC-17)',
    description:
      'Cập nhật tên, môi trường hoặc đổi API Key mới. ' +
      'Nếu đổi key mới, hệ thống tự động reset trạng thái kết nối về UNVERIFIED.',
  })
  @ApiOkEnvelope(CarrierCredentialResponseDto, {
    description: 'Cấu hình hãng sau khi cập nhật',
  })
  async update(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() dto: UpdateCarrierCredentialDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CarrierCredentialResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    const tenantId = this.requireTenantId(user);
    return this.service.update(tenantId, id, dto);
  }

  /**
   * Task 1-18: Xóa cấu hình API Key (BUC-18)
   */
  @Delete(':id')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN')
  @ApiOperation({
    summary: 'Xóa cấu hình API Key hãng vận chuyển (Task 1-18 / BUC-18)',
    description:
      'Gỡ kết nối với hãng vận chuyển. Sử dụng Soft Delete để bảo toàn lịch sử đơn hàng và đối soát.',
  })
  async delete(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<{ message: string }> {
    const tenantId = this.requireTenantId(user);
    await this.service.delete(tenantId, id);
    return { message: 'Gỡ kết nối với hãng vận chuyển thành công.' };
  }

  /**
   * Task 1-19: Test kết nối API Hãng - Ping Test (BUC-19)
   */
  @Post(':id/test')
  @HttpCode(200)
  @RequireRoles('TENANT_ADMIN')
  @ApiOperation({
    summary: 'Test kết nối API Hãng - Ping Test (Task 1-19 / BUC-19)',
    description:
      'Gửi request HTTP kiểm tra thực tế tới Sandbox/Staging của hãng (timeout 8s), ' +
      'đo latency thực tế và cập nhật trạng thái CONNECTED / FAILED vào Database.',
  })
  @ApiOkEnvelope(PingTestResultDto, {
    description: 'Kết quả kiểm tra kết nối API hãng',
  })
  async pingTest(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<PingTestResultDto> {
    const tenantId = this.requireTenantId(user);
    return this.service.pingTest(tenantId, id);
  }

  private requireTenantId(user: AuthPrincipal): string {
    if (!user.tenantId) {
      throw carrierCredentialTenantRequired();
    }
    return user.tenantId;
  }
}
