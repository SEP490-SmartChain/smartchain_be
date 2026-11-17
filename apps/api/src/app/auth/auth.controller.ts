import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBearerAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import type { CookieOptions, Request, Response } from 'express';

import {
  ACTOR_SCOPES,
  AuthenticatedOnly,
  CurrentUser,
  IamService,
  LoginDto,
  PublicRoute,
  type AuthPrincipal,
  type AuthProfile,
  type SessionResult,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiOkNullEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { verifyAuthOrigin } from './verify-auth-origin';

const COOKIE_NAME = 'orca_refresh';
const COOKIE_PATH = '/api/v1/auth';

class AuthUserDto implements AuthProfile {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) tenantId!: string | null;
  @ApiProperty({
    enum: ACTOR_SCOPES,
    description: 'Actor scope used by the portal to route login (additive).',
  })
  actorScope!: AuthProfile['actorScope'];
  @ApiProperty({
    enum: ['PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED', 'CLOSED'],
    nullable: true,
    description: 'Current seller service state; null for platform identities.',
  })
  serviceStatus!: AuthProfile['serviceStatus'];
  @ApiProperty() email!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty({ nullable: true }) phone!: string | null;
  @ApiProperty({
    description: 'HTTPS avatar URL or private object-storage key',
    nullable: true,
  })
  avatarUrl!: string | null;
  @ApiProperty({ type: [String] }) roles!: AuthProfile['roles'];
  @ApiProperty({ type: [String] }) permissions!: readonly string[];
  @ApiProperty({
    type: [String],
    description: 'Current warehouse assignments; never used as JWT authority.',
  })
  warehouseIds!: readonly string[];
  @ApiPropertyOptional({
    description: 'Whether a Google account is linked to this seller profile.',
  })
  googleSubLinked?: boolean;
  @ApiPropertyOptional({
    description: 'Optimistic lock version for Google account linking.',
  })
  version?: number;
}
class AuthDataDto {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ example: 900 }) expiresIn!: number;
  @ApiProperty({ type: AuthUserDto }) user!: AuthUserDto;
}

/** Response allowlist: never forward unknown fields (e.g. passwordHash) to the client. */
function toAuthUser(user: AuthProfile): AuthUserDto {
  return {
    userId: user.userId,
    tenantId: user.tenantId,
    actorScope: user.actorScope,
    serviceStatus: user.serviceStatus ?? null,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone,
    avatarUrl: user.avatarUrl,
    roles: user.roles,
    permissions: user.permissions,
    warehouseIds: user.warehouseIds ?? [],
    ...(typeof user.googleSubLinked === 'boolean'
      ? { googleSubLinked: user.googleSubLinked }
      : {}),
    ...(typeof user.version === 'number' ? { version: user.version } : {}),
  };
}

@ApiTags('auth')
@ApiErrorEnvelope(400, 'Invalid request')
@ApiErrorEnvelope(401, 'Invalid credentials or session')
@ApiErrorEnvelope(403, 'Suspended account or insufficient permission')
@Controller('v1/auth')
export class AuthController {
  constructor(
    private readonly iam: IamService,
    private readonly config: ConfigService,
  ) {}

  @PublicRoute()
  @Post('login')
  @HttpCode(200)
  @ApiOkEnvelope(AuthDataDto)
  @ApiErrorEnvelope(409, 'Provide workspaceSlug to disambiguate the account')
  async login(
    @Body() input: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthDataDto> {
    this.verifyOrigin(request);
    return this.deliver(await this.iam.login(input), response);
  }

  @PublicRoute()
  @Post('refresh')
  @HttpCode(200)
  @ApiOkEnvelope(AuthDataDto)
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthDataDto> {
    this.verifyOrigin(request);
    return this.deliver(
      await this.iam.refresh(this.readCookie(request)),
      response,
    );
  }

  @PublicRoute()
  @Post('logout')
  @HttpCode(200)
  @ApiOkNullEnvelope()
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<null> {
    this.verifyOrigin(request);
    try {
      const authHeader = request.headers.authorization;
      const accessToken = authHeader?.startsWith('Bearer ')
        ? authHeader.slice(7)
        : undefined;
      await this.iam.logout(this.readCookie(request), accessToken);
    } catch (error) {
      // Logout stays idempotent when a browser holds an expired or invalid cookie.
      if (
        !(
          error instanceof ApplicationError &&
          error.category === 'AUTHENTICATION'
        )
      )
        throw error;
    }
    response.clearCookie(COOKIE_NAME, this.cookieOptions());
    response.setHeader('Cache-Control', 'no-store');
    return null;
  }

  @AuthenticatedOnly()
  @Get('me')
  @ApiBearerAuth()
  @ApiOkEnvelope(AuthUserDto)
  me(
    @CurrentUser() user: AuthPrincipal,
    @Res({ passthrough: true }) response: Response,
  ): AuthProfile {
    response.setHeader('Cache-Control', 'no-store');
    return toAuthUser(user);
  }

  private deliver(result: SessionResult, response: Response): AuthDataDto {
    response.cookie(COOKIE_NAME, result.refreshToken, {
      ...this.cookieOptions(),
      ...(result.rememberSession ? { expires: result.expiresAt } : {}),
    });
    response.setHeader('Cache-Control', 'no-store');
    return {
      accessToken: result.accessToken,
      expiresIn: result.expiresIn,
      user: toAuthUser(result.user),
    };
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: !['development', 'test'].includes(
        this.config.get<string>('NODE_ENV', 'production'),
      ),
      sameSite: 'strict',
      path: COOKIE_PATH,
    };
  }

  private readCookie(request: Request): string {
    return (
      request.headers.cookie
        ?.split(';')
        .map((item) => item.trim())
        .find((item) => item.startsWith(`${COOKIE_NAME}=`))
        ?.slice(COOKIE_NAME.length + 1) ?? ''
    );
  }

  private verifyOrigin(request: Request): void {
    verifyAuthOrigin(
      request,
      this.config.getOrThrow<string>('AUTH_WEB_ORIGIN'),
    );
  }
}
