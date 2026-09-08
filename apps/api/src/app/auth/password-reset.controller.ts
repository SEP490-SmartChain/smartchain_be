import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

import {
  PasswordResetConfirmService,
  PasswordResetRequestService,
  PublicRoute,
  RequestPasswordResetDto,
  RequestPasswordResetResponseData,
  ResetPasswordDto,
  ResetPasswordResponseData,
} from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('auth')
@ApiErrorEnvelope(400, 'Invalid request')
@ApiErrorEnvelope(403, 'Request origin is not allowed')
@ApiErrorEnvelope(429, 'Too many requests')
@ApiErrorEnvelope(503, 'Password reset service unavailable')
@Controller('v1/auth')
export class PasswordResetController {
  constructor(
    private readonly service: PasswordResetRequestService,
    private readonly confirmService: PasswordResetConfirmService,
    private readonly config: ConfigService,
  ) {}

  @PublicRoute()
  @Post('password-resets')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirm password reset with token',
    description:
      'Redeems a valid password reset token, updates user password, and revokes previous sessions.',
  })
  @ApiOkEnvelope(ResetPasswordResponseData)
  async resetPassword(
    @Body() input: ResetPasswordDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ResetPasswordResponseData> {
    this.verifyOrigin(request);
    response.setHeader('Cache-Control', 'no-store');
    return this.confirmService.confirm(input);
  }

  @PublicRoute()
  @Post('password-reset-requests')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Request password reset link',
    description:
      'Initiates a password reset flow by sending a link to the user email if an eligible workspace account exists.',
  })
  @ApiOkEnvelope(RequestPasswordResetResponseData)
  async requestPasswordReset(
    @Body() input: RequestPasswordResetDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RequestPasswordResetResponseData> {
    this.verifyOrigin(request);
    response.setHeader('Cache-Control', 'no-store');

    const incomingId =
      request.headers['x-request-id'] ?? (request as { id?: string }).id;
    const isValidId =
      typeof incomingId === 'string' &&
      incomingId.length >= 1 &&
      incomingId.length <= 128 &&
      !/[\r\n]/.test(incomingId);
    const requestId = isValidId ? incomingId : randomUUID();
    (request as { id?: string }).id = requestId;
    response.setHeader('x-request-id', requestId);

    const peerIp = request.ip || request.socket.remoteAddress || '127.0.0.1';

    return this.service.requestPasswordReset(input, {
      requestId,
      peerIp,
    });
  }

  private verifyOrigin(request: Request): void {
    const origin = request.headers.origin;
    const isJson = request.is('application/json');
    const configuredOrigin = this.config.getOrThrow<string>('AUTH_WEB_ORIGIN');
    const port = this.config.get<number>('PORT', 3000);
    const nodeEnv = this.config.get<string>('NODE_ENV', 'development');
    const isDev = nodeEnv === 'development' || nodeEnv === 'test';

    const isAllowed =
      origin === configuredOrigin ||
      (isDev &&
        (origin === `http://localhost:${port}` ||
          origin === `http://127.0.0.1:${port}`));

    if (!isJson || (origin && !isAllowed)) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'Request origin is not allowed.',
        messageKey: 'common.forbidden',
      });
    }
  }
}
