import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import {
  ConfirmPasswordResetDto,
  ConfirmPasswordResetResponseData,
  PasswordResetConfirmService,
  PasswordResetRequestService,
  PublicRoute,
  RequestPasswordResetDto,
  RequestPasswordResetResponseData,
  VerifyResetTokenQueryDto,
  VerifyResetTokenResponseData,
} from '@smartchain/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { getRequestId } from '../common/http/request-context';
import {
  verifyAuthOrigin,
  verifyAuthOriginForRead,
} from './verify-auth-origin';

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
    verifyAuthOrigin(
      request,
      this.config.getOrThrow<string>('AUTH_WEB_ORIGIN'),
    );
    response.setHeader('Cache-Control', 'no-store');

    const requestId = getRequestId(request);

    const peerIp = request.ip || request.socket.remoteAddress || '127.0.0.1';

    return this.service.requestPasswordReset(input, {
      requestId,
      peerIp,
    });
  }

  @PublicRoute()
  @Get('verify-reset-token')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Verify a password reset token',
    description:
      'Read-only pre-flight check for a one-time password reset token, so the client can show an invalid-link state before the user fills in a new password.',
  })
  @ApiOkEnvelope(VerifyResetTokenResponseData)
  async verifyResetToken(
    @Query() query: VerifyResetTokenQueryDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VerifyResetTokenResponseData> {
    verifyAuthOriginForRead(
      request,
      this.config.getOrThrow<string>('AUTH_WEB_ORIGIN'),
    );
    response.setHeader('Cache-Control', 'no-store');

    const requestId = getRequestId(request);

    const peerIp = request.ip || request.socket.remoteAddress || '127.0.0.1';

    return this.confirmService.verifyResetToken(query.token, {
      requestId,
      peerIp,
    });
  }

  @PublicRoute()
  @Post('reset-password')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirm password reset',
    description:
      'Consumes a one-time password reset token and sets a new password for the owning account.',
  })
  @ApiOkEnvelope(ConfirmPasswordResetResponseData)
  async confirmPasswordReset(
    @Body() input: ConfirmPasswordResetDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ConfirmPasswordResetResponseData> {
    verifyAuthOrigin(
      request,
      this.config.getOrThrow<string>('AUTH_WEB_ORIGIN'),
    );
    response.setHeader('Cache-Control', 'no-store');

    const requestId = getRequestId(request);

    const peerIp = request.ip || request.socket.remoteAddress || '127.0.0.1';

    return this.confirmService.confirmPasswordReset(input, {
      requestId,
      peerIp,
    });
  }
}
