import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';

import {
  RegisterBusinessDto,
  type RegisterBusinessResponseData,
} from '../dto/register.dto';
import { RegistrationService } from '../services/registration.service';

@Controller('auth')
export class RegistrationController {
  constructor(private readonly registrationService: RegistrationService) {}

  /**
   * POST /api/auth/register
   *
   * Đăng ký tài khoản doanh nghiệp mới (Self-Service SaaS).
   * Public endpoint - không yêu cầu authentication.
   */
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  async register(
    @Body() dto: RegisterBusinessDto,
  ): Promise<RegisterBusinessResponseData> {
    return this.registrationService.registerBusiness(dto);
  }
}
