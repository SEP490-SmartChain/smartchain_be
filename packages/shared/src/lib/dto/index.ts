import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { i18nMessage } from '../i18n';

export interface HealthResponse {
  status: 'ok' | 'degraded' | 'down';
  timestamp: string;
  uptime: number;
}

export interface ApiMeta {
  timestamp: string;
  path: string;
  requestId: string;
  pagination?: CursorPaginationMeta;
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  meta: ApiMeta;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  statusCode: number;
  details?: unknown;
}

export interface ApiErrorResponse {
  success: false;
  error: ApiErrorBody;
  meta: ApiMeta;
}

export interface CursorPaginationMeta {
  limit: number;
  hasNext: boolean;
  nextCursor: string | null;
}

export interface CursorPaginatedData<T> {
  items: T[];
  pagination: CursorPaginationMeta;
}

/** Query contract shared by list endpoints. */
export class CursorPaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(100, { message: i18nMessage('validation.maximum', { max: 100 }) })
  limit = 20;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(512, {
    message: i18nMessage('validation.maxLength', { max: 512 }),
  })
  cursor?: string;
}
