import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';

import {
  CurrentUser,
  RequireRoles,
  type AuthPrincipal,
  WebhookEndpointService,
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
  WebhookEndpointResponseDto,
  WebhookTestResponseDto,
} from '@smartchain/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('webhooks')
@Controller('v1/webhooks')
@ApiBearerAuth()
@RequireRoles('TENANT_ADMIN')
@ApiErrorEnvelope(400, 'Invalid request data')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Insufficient permissions - TENANT_ADMIN role required')
@ApiErrorEnvelope(404, 'Webhook endpoint not found')
export class WebhookEndpointController {
  constructor(private readonly webhookService: WebhookEndpointService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({
    summary: 'Create a new webhook endpoint',
    description:
      'Creates a webhook endpoint for receiving SmartChain events. ' +
      'URL must be HTTPS and cannot point to private networks (SSRF protection). ' +
      'Secret will be auto-generated if not provided.',
  })
  @ApiCreatedEnvelope(WebhookEndpointResponseDto)
  @ApiErrorEnvelope(422, 'URL validation failed (SSRF or invalid format)')
  async create(
    @CurrentUser() user: AuthPrincipal,
    @Body() dto: CreateWebhookEndpointDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<WebhookEndpointResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    return this.webhookService.create(user.tenantId!, dto);
  }

  @Get()
  @HttpCode(200)
  @ApiOperation({
    summary: 'List all webhook endpoints',
    description:
      'Retrieves all webhook endpoints for the authenticated tenant.',
  })
  @ApiQuery({
    name: 'includeInactive',
    required: false,
    type: Boolean,
    description: 'Include inactive webhook endpoints in the response',
  })
  @ApiOkEnvelope(WebhookEndpointResponseDto, { isArray: true })
  async list(
    @CurrentUser() user: AuthPrincipal,
    @Query('includeInactive') includeInactive: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<WebhookEndpointResponseDto[]> {
    response.setHeader('Cache-Control', 'no-store');
    const includeInactiveBool = includeInactive === 'true';
    return this.webhookService.findAll(user.tenantId!, includeInactiveBool);
  }

  @Get(':id')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Get a webhook endpoint by ID',
    description:
      'Retrieves details of a specific webhook endpoint. Secret is masked for security.',
  })
  @ApiOkEnvelope(WebhookEndpointResponseDto)
  async getById(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<WebhookEndpointResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    return this.webhookService.findById(user.tenantId!, id);
  }

  @Put(':id')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Update a webhook endpoint',
    description:
      'Updates an existing webhook endpoint. All fields are optional. ' +
      'Provide a new secret to rotate the signing key.',
  })
  @ApiOkEnvelope(WebhookEndpointResponseDto)
  @ApiErrorEnvelope(422, 'URL validation failed (SSRF or invalid format)')
  async update(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() dto: UpdateWebhookEndpointDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<WebhookEndpointResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    return this.webhookService.update(user.tenantId!, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete a webhook endpoint',
    description:
      'Soft deletes a webhook endpoint. The endpoint will stop receiving events immediately.',
  })
  @ApiResponse({
    status: 204,
    description: 'Webhook endpoint deleted successfully',
  })
  async delete(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<void> {
    await this.webhookService.delete(user.tenantId!, id);
  }

  @Post(':id/test')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Test a webhook endpoint',
    description:
      'Sends a test ping to the webhook endpoint to verify connectivity. ' +
      'Returns response time and status code. Timeout is 10 seconds.',
  })
  @ApiOkEnvelope(WebhookTestResponseDto)
  async testPing(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<WebhookTestResponseDto> {
    response.setHeader('Cache-Control', 'no-store');
    return this.webhookService.testPing(user.tenantId!, id);
  }
}
