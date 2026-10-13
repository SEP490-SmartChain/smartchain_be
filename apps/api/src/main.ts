/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

// reflect-metadata must load before any decorated class so Nest can read
// the metadata emitted by emitDecoratorMetadata (DI + route reflection).
import 'reflect-metadata';

// Process boundary: api process must NEVER load or use WORKER_DATABASE_URL
process.env['ORCA_PROCESS_TYPE'] = 'api';
delete process.env['WORKER_DATABASE_URL'];

import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app/app.module';
import { setupSwagger } from './app/common/openapi/swagger';
import { configureTrustedProxy } from './app/config/trusted-proxy';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  app.useLogger(app.get(PinoLogger));
  app.enableShutdownHooks();
  app.useGlobalPipes(
    new ValidationPipe({
      forbidNonWhitelisted: true,
      transform: true,
      whitelist: true,
    }),
  );
  const globalPrefix = 'api';
  app.setGlobalPrefix(globalPrefix);
  const config = app.get(ConfigService);
  configureTrustedProxy(app, config);
  app.enableCors({
    origin: config.getOrThrow<string>('AUTH_WEB_ORIGIN'),
    credentials: true,
  });
  if (config.get<boolean>('SWAGGER_ENABLED', true)) {
    setupSwagger(app);
  }
  const port = config.getOrThrow<number>('PORT');
  await app.listen(port);
  Logger.log(
    `🚀 Application is running on: http://localhost:${port}/${globalPrefix}`,
  );
}

void bootstrap();
