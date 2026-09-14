import {
  Post,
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
  ChangeStaffAccountStatusDto,
  CreateStaffAccountDto,
  CurrentUser,
  RequireRoles,
  StaffAccountListQueryDto,
  StaffAccountService,
  type AuthPrincipal,
  type AuthRole,
  type StaffAccount,
  type StaffAccountPage,
  type StaffAccountStatus,
} from '@smartchain/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiCreatedEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class StaffAccountDto implements StaffAccount {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty({ format: 'email' }) email!: string;
  @ApiProperty({
    type: [String],
    enum: ['TENANT_ADMIN', 'DISPATCHER', 'ACCOUNTANT'],
  })
  roles!: readonly AuthRole[];
  @ApiProperty({ format: 'date-time', nullable: true })
  lastSessionAt!: Date | null;
  @ApiProperty({ enum: ['ACTIVE', 'LOCKED'] })
  status!: StaffAccountStatus;
}

@ApiTags('identity-access')
@ApiBearerAuth()
@RequireRoles('TENANT_ADMIN')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Tenant Admin access is required')
@Controller('v1/iam/users')
export class StaffAccountsController {
  constructor(private readonly staffAccounts: StaffAccountService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a staff account and send invitation email' })
  @ApiCreatedEnvelope(StaffAccountDto, {
    description: 'Staff account created successfully',
  })
  @ApiErrorEnvelope(409, 'Email already exists in this workspace')
  @ApiErrorEnvelope(400, 'Invalid request payload')
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: CreateStaffAccountDto,
  ): Promise<StaffAccount> {
    return this.staffAccounts.create(actor, input);
  }

  @Get()
  @ApiOperation({ summary: 'List staff accounts in the current workspace' })
  @ApiPaginatedEnvelope(
    StaffAccountDto,
    'Staff accounts in the authenticated tenant workspace',
  )
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: StaffAccountListQueryDto,
  ): Promise<StaffAccountPage> {
    return this.staffAccounts.list(actor, query);
  }

  @Patch(':userId/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Lock or unlock a staff account' })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiOkEnvelope(StaffAccountDto, {
    description: 'Locks or unlocks a staff account',
  })
  @ApiErrorEnvelope(404, 'Staff account does not exist in this workspace')
  @ApiErrorEnvelope(422, 'Tenant Admin cannot lock their own account')
  @ApiErrorEnvelope(400, 'Invalid user ID or account status')
  changeStatus(
    @CurrentUser() actor: AuthPrincipal,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
    @Body() input: ChangeStaffAccountStatusDto,
  ): Promise<StaffAccount> {
    return this.staffAccounts.changeStatus(actor, userId, input.status);
  }
}
