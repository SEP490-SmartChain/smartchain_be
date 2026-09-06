import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('SmartChain API')
    .setDescription(
      [
        'SmartChain multi-tenant logistics orchestration API.',
        '',
        'Error messages support Vietnamese and English. Select a language with',
        '`?lang`, `x-lang`, a `lang` cookie, or `Accept-Language`; Vietnamese is',
        'the fallback. Clients must branch on stable `error.code`, not translated',
        '`error.message`.',
      ].join('\n'),
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);

  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'docs-json',
    swaggerOptions: {
      persistAuthorization: true,
    },
  });
}
