import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import type { Request } from 'express';

import {
  PublicRoute,
  RegistrationService,
  RegisterBusinessDto,
  RegisterBusinessResponseData,
} from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('auth')
@Controller('v1/auth')
export class RegistrationController {
  constructor(
    private readonly registrationService: RegistrationService,
    private readonly config: ConfigService,
  ) {}

  @PublicRoute()
  @Post('register')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Register a new business workspace',
    description:
      'Creates a new workspace (tenant) and its initial tenant administrator account. ' +
      'This endpoint is public and does not require authentication.',
  })
  @ApiOkEnvelope(RegisterBusinessResponseData)
  @ApiErrorEnvelope(400, 'Invalid registration data')
  @ApiErrorEnvelope(403, 'Request origin is not allowed')
  @ApiErrorEnvelope(
    409,
    'Company name or Tax ID is already registered to another business',
  )
  async register(
    @Body() input: RegisterBusinessDto,
    @Req() request: Request,
  ): Promise<RegisterBusinessResponseData> {
    this.verifyOrigin(request);
    return this.registrationService.registerBusiness(input);
  }

  private verifyOrigin(request: Request): void {
    const origin = request.headers.origin;
    const isJson = request.is('application/json');
    if (
      !isJson ||
      (origin && origin !== this.config.getOrThrow<string>('AUTH_WEB_ORIGIN'))
    ) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'Request origin is not allowed.',
        messageKey: 'common.forbidden',
      });
    }
  }
}
