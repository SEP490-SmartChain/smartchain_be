import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsOptional } from 'class-validator';

import {
  i18nMessage,
  type RealtimeCategory,
  type RealtimeParams,
  type RealtimeSeverity,
} from '@orca/shared';

import type {
  InAppNotificationDto,
  NotificationListQueryDto,
  NotificationListResponseDto,
  NotificationReadAllResponseDto,
  NotificationReadResponseDto,
  UnreadCountResponseDto,
} from '../../shared';

export type {
  InAppNotificationDto,
  NotificationListQueryDto,
  NotificationListResponseDto,
  NotificationReadAllResponseDto,
  NotificationReadResponseDto,
  UnreadCountResponseDto,
};

export const REALTIME_CATEGORIES: readonly RealtimeCategory[] = [
  'INBOUND',
  'OUTBOUND',
  'SHIPMENT',
  'INVENTORY',
  'ORDER',
  'COMMERCIAL',
  'FINANCE',
  'CLAIM',
  'SYSTEM',
];

export const REALTIME_SEVERITIES: readonly RealtimeSeverity[] = [
  'INFO',
  'SUCCESS',
  'WARNING',
  'CRITICAL',
];

const REALTIME_CATEGORY_SET: ReadonlySet<string> = new Set(REALTIME_CATEGORIES);

export function isRealtimeCategory(value: unknown): value is RealtimeCategory {
  return typeof value === 'string' && REALTIME_CATEGORY_SET.has(value);
}

export class NotificationReadAllBodyDto {
  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'Optional ISO-8601 cutoff timestamp; only notifications created at or before this time are marked read.',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nMessage('validation.isoDate') })
  beforeIso?: string;
}

export class InAppNotificationViewDto implements InAppNotificationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  dedupKey!: string;

  @ApiProperty()
  topic!: string;

  @ApiProperty({ enum: REALTIME_CATEGORIES })
  category!: RealtimeCategory;

  @ApiProperty({ enum: REALTIME_SEVERITIES })
  severity!: RealtimeSeverity;

  @ApiProperty()
  titleKey!: string;

  @ApiProperty()
  bodyKey!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
  })
  params!: RealtimeParams;

  @ApiProperty()
  targetPath!: string;

  @ApiProperty()
  resourceType!: string;

  @ApiProperty({ nullable: true, type: String })
  resourceId!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty()
  isRead!: boolean;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  readAt!: string | null;
}

export class NotificationPaginationMetaDto {
  @ApiProperty()
  limit!: number;

  @ApiProperty()
  hasNext!: boolean;

  @ApiProperty({ nullable: true, type: String })
  nextCursor!: string | null;
}

export class NotificationListViewDto implements NotificationListResponseDto {
  @ApiProperty({ type: [InAppNotificationViewDto] })
  items!: readonly InAppNotificationDto[];

  @ApiProperty()
  unreadCount!: number;

  @ApiProperty({ type: NotificationPaginationMetaDto })
  pagination!: NotificationPaginationMetaDto;
}

export class UnreadCountViewDto implements UnreadCountResponseDto {
  @ApiProperty()
  unreadCount!: number;
}

export class NotificationReadViewDto implements NotificationReadResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'date-time' })
  readAt!: string;

  @ApiProperty()
  unreadCount!: number;
}

export class NotificationReadAllViewDto
  implements NotificationReadAllResponseDto
{
  @ApiProperty()
  markedCount!: number;

  @ApiProperty()
  unreadCount!: number;
}
