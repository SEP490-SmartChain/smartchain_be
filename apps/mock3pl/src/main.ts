import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import { Mock3plModule } from './app/mock3pl.module';

async function bootstrap() {
  const app = await NestFactory.create(Mock3plModule);
  app.enableShutdownHooks();
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.setGlobalPrefix('mock3pl');
  const config = new DocumentBuilder()
    .setTitle('ORCA Mock 3PL')
    .setVersion('1')
    .build();
  SwaggerModule.setup(
    'mock3pl/docs',
    app,
    SwaggerModule.createDocument(app, config),
  );
  const port = process.env.PORT || 3100;
  await app.listen(port, process.env['MOCK_HOST'] ?? '0.0.0.0');
  Logger.log(`🧪 mock3pl listening on http://localhost:${port}/mock3pl`);
}

void bootstrap();
