import { ApiProperty } from '@nestjs/swagger';
import { i18nMessage } from '@smartchain/shared';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

const UUID_OR_SLUG_REGEX =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9]+(?:-[a-z0-9]+)*)$/i;

export class TenantIdOrSlugParamDto {
  @ApiProperty({
    description: 'Workspace UUID or workspace slug identifier',
    example: 'acme-logistics',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  @Matches(UUID_OR_SLUG_REGEX, {
    message: i18nMessage('validation.tenantIdOrSlug'),
  })
  idOrSlug!: string;
}
