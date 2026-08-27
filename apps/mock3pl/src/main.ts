import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { Mock3plModule } from './app/mock3pl.module';

async function bootstrap() {
  const app = await NestFactory.create(Mock3plModule);
  app.enableShutdownHooks();
  app.setGlobalPrefix('mock3pl');
  const port = process.env.PORT || 3002;
  await app.listen(port);
  Logger.log(`🧪 mock3pl listening on http://localhost:${port}/mock3pl`);
}

void bootstrap();
