/**
 * apps/worker — composition root bất đồng bộ.
 *
 * Worker không phơi HTTP nghiệp vụ; nó tiêu thụ job từ BullMQ. Dùng
 * application context thay vì HTTP server (chỉ mở cổng cho health check nếu cần).
 */
import 'reflect-metadata';

// Process boundary: worker process connects with WORKER_DATABASE_URL role orca_worker_app
process.env['ORCA_PROCESS_TYPE'] = 'worker';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { WorkerModule } from './app/worker.module';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  await app.init();
  Logger.log('🛠️  SmartChain worker started — consuming BullMQ jobs');

  // The current scaffold has no queue consumer handle yet. Keep the application
  // context alive now, and close it cleanly when Docker forwards a stop signal.
  const keepAlive = setInterval(() => undefined, 60_000);
  await new Promise<void>((resolve) => {
    const shutdown = () => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      resolve();
    };

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });

  clearInterval(keepAlive);
  await app.close();
}

void bootstrap();
