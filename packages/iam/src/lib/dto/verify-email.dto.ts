import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsNumberString, Length } from 'class-validator';

export class VerifyEmailDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'Email người dùng cần xác thực',
  })
  @IsEmail({}, { message: 'Email không đúng định dạng' })
  @IsNotEmpty()
  readonly email!: string;

  @ApiProperty({
    example: '849201',
    description: 'Mã OTP 6 chữ số nhận từ Email',
  })
  @IsNotEmpty({ message: 'Mã OTP không được để trống' })
  @Length(6, 6, { message: 'Mã OTP phải có đúng 6 chữ số' })
  @IsNumberString({}, { message: 'Mã OTP chỉ bao gồm chữ số' })
  readonly otp!: string;
}
