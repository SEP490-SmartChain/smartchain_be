import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsDate, IsString, Length } from 'class-validator';
import { i18nMessage } from '@smartchain/shared';

export class DeactivateProductDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @Length(3, 500, {
    message: i18nMessage('validation.length', { min: 3, max: 500 }),
  })
  reason!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @Type(() => Date)
  @IsDate({ message: i18nMessage('validation.isoDate') })
  expectedUpdatedAt!: Date;
}
