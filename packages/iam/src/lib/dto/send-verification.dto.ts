import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty } from 'class-validator';

export class SendVerificationDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'Địa chỉ Email người dùng nhận mã xác thực OTP',
  })
  @IsEmail({}, { message: 'Email không đúng định dạng' })
  @IsNotEmpty({ message: 'Email không được để trống' })
  readonly email!: string;
}
