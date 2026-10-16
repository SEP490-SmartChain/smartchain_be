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
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';
import { i18nMessage } from '@orca/shared';

import {
  ChangeStaffAccountStatusDto,
  AuthenticatedOnly,
  CreateStaffAccountDto,
  CurrentUser,
  PublicRoute,
  RequireRoles,
  StaffAccountListQueryDto,
  StaffAccountService,
  TENANT_ROLES,
  ORCA_ROLES,
  UpdateStaffProfileDto,
  type AuthPrincipal,
  type AuthRole,
  type StaffAccount,
  type StaffAccountPage,
  type StaffAccountStatus,
} from '@orca/iam';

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
  @ApiProperty({ nullable: true }) phone!: string | null;
  @ApiProperty({
    description: 'HTTPS avatar URL or private object-storage key',
    nullable: true,
  })
  avatarUrl!: string | null;
  @ApiProperty({
    type: [String],
    enum: TENANT_ROLES,
    description: 'Tenant-scoped roles only; platform codes are never returned.',
  })
  roles!: readonly AuthRole[];
  @ApiProperty({ format: 'date-time', nullable: true })
  lastSessionAt!: Date | null;
  @ApiProperty({ enum: ['ACTIVE', 'LOCKED', 'PENDING'] })
  status!: StaffAccountStatus;
}

class ProfileDto extends StaffAccountDto {
  @ApiProperty({
    type: [String],
    enum: ORCA_ROLES,
    description: 'Current roles in the account actor scope',
  })
  override roles: readonly AuthRole[] = [];
}

/** Fix P1 #2: DTO cho endpoint chấp nhận lời mời */
class AcceptInvitationDto {
  @ApiProperty({ description: 'Invitation token received via email' })
  @IsString({ message: i18nMessage('validation.string') })
  token!: string;

  @ApiProperty({ minLength: 8, maxLength: 128, format: 'password' })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(8, 128, { message: i18nMessage('auth.passwordLength') })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_])\S+$/, {
    message: i18nMessage('auth.passwordComplexity'),
  })
  newPassword!: string;
}

class ParseUserIdOrMePipe implements PipeTransform<string, Promise<string>> {
  private readonly uuidPipe = new ParseUUIDPipe({ version: '4' });

  async transform(value: string, metadata: ArgumentMetadata): Promise<string> {
    if (value === 'me') return value;
    return this.uuidPipe.transform(value, metadata);
  }
}

@ApiTags('identity-access')
@ApiBearerAuth()
@RequireRoles('SELLER_OWNER')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Seller Owner access is required')
@Controller('v1/iam/users')
export class StaffAccountsController {
  constructor(private readonly staffAccounts: StaffAccountService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a staff account and send invitation email' })
  @ApiCreatedEnvelope(StaffAccountDto, 'Staff account created successfully')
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
  @ApiErrorEnvelope(422, 'Seller Owner cannot lock their own account')
  @ApiErrorEnvelope(400, 'Invalid user ID or account status')
  changeStatus(
    @CurrentUser() actor: AuthPrincipal,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
    @Body() input: ChangeStaffAccountStatusDto,
  ): Promise<StaffAccount> {
    return this.staffAccounts.changeStatus(actor, userId, input.status);
  }

  @Patch(':userId')
  @RequireRoles()
  @AuthenticatedOnly()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Update own profile, or an authorized seller staff profile',
  })
  @ApiParam({
    name: 'userId',
    description: 'Staff member user ID (UUID v4) or "me" for current user',
  })
  @ApiOkEnvelope(ProfileDto, {
    description: 'Staff profile updated successfully',
  })
  @ApiErrorEnvelope(400, 'Invalid user ID or request payload')
  @ApiErrorEnvelope(403, 'Non-owner cannot edit another staff member profile')
  @ApiErrorEnvelope(404, 'Staff account does not exist in this workspace')
  updateProfile(
    @CurrentUser() actor: AuthPrincipal,
    @Param('userId', new ParseUserIdOrMePipe()) userId: string,
    @Body() input: UpdateStaffProfileDto,
  ): Promise<StaffAccount> {
    return this.staffAccounts.updateProfile(actor, userId, input);
  }

  /**
   * Fix P1 #2: Accept invitation — set password, activate user.
   * Endpoint công khai (không cần JWT).
   * SRS Report 3 p.88-89: token dùng một lần, hết hạn sau 48h.
   */
  @Post('accept-invitation')
  @PublicRoute()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Accept a staff invitation and set password',
    description:
      'Validates the one-time INVITATION token, sets the user password, and activates the account (PENDING → ACTIVE).',
  })
  @ApiOkEnvelope(StaffAccountDto, {
    description: 'Account activated successfully',
  })
  @ApiErrorEnvelope(400, 'Token is invalid, expired, or already used')
  acceptInvitation(@Body() input: AcceptInvitationDto): Promise<StaffAccount> {
    return this.staffAccounts.acceptInvitation({
      rawToken: input.token,
      newPassword: input.newPassword,
    });
  }
}
