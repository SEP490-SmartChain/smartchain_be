import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

import { WEBHOOK_EVENT_TOPICS } from '../webhooks/webhook-event-topics';

/**
 * Query DTO for listing webhook endpoints
 */
export class ListWebhookEndpointsQueryDto {
  @ApiPropertyOptional({
    description: 'Include inactive webhook endpoints in the response',
    type: Boolean,
    default: false,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    if (value === true || value === 'true') {
      return true;
    }
    if (value === false || value === 'false') {
      return false;
    }
    return value;
  })
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  includeInactive?: boolean;
}

/**
 * DTO for creating a new webhook endpoint
 */
export class CreateWebhookEndpointDto {
  @ApiProperty({
    description: 'HTTPS endpoint URL to receive webhook events',
    example: 'https://erp.example.com/api/webhooks/smartchain',
    maxLength: 500,
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @IsUrl(
    { protocols: ['https'], require_protocol: true },
    { message: i18nMessage('webhook.httpsRequired') },
  )
  @Length(10, 500, {
    message: i18nMessage('validation.lengthBetween', { min: 10, max: 500 }),
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  url!: string;

  @ApiPropertyOptional({
    description:
      'Secret key for HMAC-SHA256 signature verification. If not provided, system will generate one.',
    minLength: 32,
    maxLength: 128,
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(32, 128, {
    message: i18nMessage('validation.lengthBetween', { min: 32, max: 128 }),
  })
  @Matches(/^whsec_[A-Za-z0-9_-]{32,}$/, {
    message: i18nMessage('webhook.secretFormat'),
  })
  secret?: string;

  @ApiProperty({
    description:
      'Closed set of Report 3 event topics this endpoint subscribes to',
    example: ['order.ingested', 'order.routed'],
    enum: WEBHOOK_EVENT_TOPICS,
    isArray: true,
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @ArrayUnique({ message: i18nMessage('webhook.invalidEventType') })
  @IsString({ each: true, message: i18nMessage('validation.string') })
  @IsIn([...WEBHOOK_EVENT_TOPICS], {
    each: true,
    message: i18nMessage('webhook.invalidEventType'),
  })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v: string) => (typeof v === 'string' ? v.trim() : v))
      : value,
  )
  eventTypes!: string[];

  @ApiPropertyOptional({
    description: 'Whether the webhook endpoint is active',
    default: true,
  })
  @IsOptional()
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive?: boolean;
}

/**
 * DTO for updating an existing webhook endpoint
 */
export class UpdateWebhookEndpointDto {
  @ApiPropertyOptional({
    description: 'HTTPS endpoint URL to receive webhook events',
    example: 'https://erp.example.com/api/webhooks/smartchain',
    maxLength: 500,
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @IsUrl(
    { protocols: ['https'], require_protocol: true },
    { message: i18nMessage('webhook.httpsRequired') },
  )
  @Length(10, 500, {
    message: i18nMessage('validation.lengthBetween', { min: 10, max: 500 }),
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  url?: string;

  @ApiPropertyOptional({
    description:
      'Secret key for HMAC-SHA256 signature verification. Provide new secret to rotate.',
    minLength: 32,
    maxLength: 128,
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(32, 128, {
    message: i18nMessage('validation.lengthBetween', { min: 32, max: 128 }),
  })
  @Matches(/^whsec_[A-Za-z0-9_-]{32,}$/, {
    message: i18nMessage('webhook.secretFormat'),
  })
  secret?: string;

  @ApiPropertyOptional({
    description:
      'Closed set of Report 3 event topics this endpoint subscribes to',
    example: ['order.ingested', 'recon.completed'],
    enum: WEBHOOK_EVENT_TOPICS,
    isArray: true,
  })
  @IsOptional()
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @ArrayUnique({ message: i18nMessage('webhook.invalidEventType') })
  @IsString({ each: true, message: i18nMessage('validation.string') })
  @IsIn([...WEBHOOK_EVENT_TOPICS], {
    each: true,
    message: i18nMessage('webhook.invalidEventType'),
  })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v: string) => (typeof v === 'string' ? v.trim() : v))
      : value,
  )
  eventTypes?: string[];

  @ApiPropertyOptional({
    description: 'Whether the webhook endpoint is active',
  })
  @IsOptional()
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive?: boolean;
}

/**
 * Response DTO for webhook endpoint
 */
export class WebhookEndpointResponseDto {
  @ApiProperty({ format: 'uuid', description: 'Webhook endpoint ID' })
  id!: string;

  @ApiProperty({
    format: 'uuid',
    description: 'Tenant ID that owns this webhook',
  })
  tenantId!: string;

  @ApiProperty({
    description: 'HTTPS endpoint URL',
    example: 'https://erp.example.com/api/webhooks/smartchain',
  })
  url!: string;

  @ApiProperty({
    description: 'Masked secret key (shows only last 4 characters)',
    example: 'whsec_****************3f9a',
  })
  maskedSecret!: string;

  @ApiProperty({
    description: 'Indicates if secret key is set',
  })
  hasSecret!: boolean;

  @ApiPropertyOptional({
    description:
      'Plaintext secret, returned once on create or rotate. Never returned by GET.',
    example: 'whsec_abcdefghijklmnopqrstuvwxyz012345',
  })
  secret?: string;

  @ApiProperty({
    description: 'Event types subscribed to',
    enum: WEBHOOK_EVENT_TOPICS,
    isArray: true,
    example: ['order.ingested', 'order.routed'],
  })
  eventTypes!: string[];

  @ApiProperty({
    description: 'Whether the webhook is active',
  })
  isActive!: boolean;

  @ApiProperty({
    description: 'Endpoint health from the last test ping',
    enum: ['UNVERIFIED', 'HEALTHY', 'FAILED'],
    example: 'UNVERIFIED',
  })
  status!: 'UNVERIFIED' | 'HEALTHY' | 'FAILED';

  @ApiPropertyOptional({
    format: 'date-time',
    nullable: true,
    description: 'Timestamp of the last test ping',
  })
  lastPingAt!: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Result message from the last test ping',
  })
  lastPingMessage!: string | null;

  @ApiProperty({
    format: 'date-time',
    description: 'Creation timestamp',
  })
  createdAt!: Date;

  @ApiProperty({
    format: 'date-time',
    description: 'Last update timestamp',
  })
  updatedAt!: Date;
}

/**
 * Response DTO for test ping operation
 */
export class WebhookTestResponseDto {
  @ApiProperty({
    description: 'Whether the test ping was successful',
  })
  success!: boolean;

  @ApiProperty({
    description: 'HTTP status code received from the endpoint',
    example: 200,
  })
  statusCode?: number;

  @ApiProperty({
    description: 'Response time in milliseconds',
    example: 125,
  })
  responseTimeMs?: number;

  @ApiProperty({
    description: 'Error message if test failed',
    example: 'Connection timeout',
  })
  error?: string;

  @ApiProperty({
    description: 'Descriptive message about the test result',
    example: 'Webhook endpoint responded successfully',
  })
  message!: string;
}
