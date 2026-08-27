/**
 * apps/worker — composition root bất đồng bộ.
 *
 * Worker không phơi HTTP nghiệp vụ; nó tiêu thụ job từ BullMQ. Dùng
 * application context thay vì HTTP server (chỉ mở cổng cho health check nếu cần).
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { WorkerModule } from './app/worker.module';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  await app.init();
  Logger.log('🛠️  SmartChain worker started — consuming BullMQ jobs');
}

void bootstrap();
