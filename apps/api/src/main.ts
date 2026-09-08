/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

// reflect-metadata must load before any decorated class so Nest can read
// the metadata emitted by emitDecoratorMetadata (DI + route reflection).
import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app/app.module';
import { setupSwagger } from './app/common/openapi/swagger';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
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
  const allowedOrigin = config.getOrThrow<string>('AUTH_WEB_ORIGIN');
  const port = config.getOrThrow<number>('PORT');
  const nodeEnv = config.get<string>('NODE_ENV', 'development');
  const isDev = nodeEnv === 'development' || nodeEnv === 'test';

  app.enableCors({
    origin: isDev
      ? [allowedOrigin, `http://localhost:${port}`, `http://127.0.0.1:${port}`]
      : allowedOrigin,
    credentials: true,
  });
  if (config.get<boolean>('SWAGGER_ENABLED', true)) {
    setupSwagger(app);
  }
  await app.listen(port);
  Logger.log(
    `🚀 Application is running on: http://localhost:${port}/${globalPrefix}`,
  );
}

void bootstrap();
