import { Global, Module } from '@nestjs/common';

import { PrismaService } from './prisma/prisma.service';

/**
 * DbModule — hạ tầng lưu trữ duy nhất của hệ thống.
 * Không module nghiệp vụ nào được nói chuyện trực tiếp với database driver.
 */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class DbModule {}
