import { ApiProperty } from '@nestjs/swagger';

export class ReceiptEvidenceResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) receivingRecordId!:
    | string
    | null;
  @ApiProperty({ format: 'uuid', required: false, nullable: true }) receiptId?:
    | string
    | null;
  @ApiProperty({ required: false, maxLength: 1000 }) note?: string;
  @ApiProperty({
    enum: ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm'],
  })
  contentType!: string;
  @ApiProperty() fileSizeBytes!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time', nullable: true })
  verifiedAt!: Date | null;
  @ApiProperty({ required: false }) canDelete?: boolean;
}
class ImageUploadUrlDto {
  @ApiProperty({ enum: ['PUT'] }) method!: 'PUT';
  @ApiProperty() uploadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  headers!: Record<string, string>;
}
export class ReceiptEvidenceUploadDto {
  @ApiProperty({ type: ReceiptEvidenceResponseDto })
  evidence!: ReceiptEvidenceResponseDto;
  @ApiProperty({ type: ImageUploadUrlDto, nullable: true })
  upload!: ImageUploadUrlDto | null;
}
export class ReceiptEvidenceListDto {
  @ApiProperty({ type: [ReceiptEvidenceResponseDto] })
  items!: ReceiptEvidenceResponseDto[];
}
export class ReceiptEvidenceDownloadDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() downloadUrl!: string;
  @ApiProperty({ maximum: 300 }) expiresInSeconds!: number;
}
export class ReceiptEvidenceDeleteDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) deletedAt!: Date;
}
