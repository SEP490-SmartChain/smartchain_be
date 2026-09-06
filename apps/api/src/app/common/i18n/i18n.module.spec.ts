import type { AddressInfo } from 'node:net';

import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { I18nMessageService } from './i18n-message.service';
import { I18nModule } from './i18n.module';

@Controller('i18n-test')
class I18nTestController {
  constructor(private readonly i18n: I18nMessageService) {}

  @Get()
  translate(): string {
    return this.i18n.translate('common.notFound', 'fallback');
  }
}

describe('I18nModule request language resolution', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({
      imports: [I18nModule],
      controllers: [I18nTestController],
    }).compile();
    app = testingModule.createNestApplication();
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/i18n-test`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('uses Vietnamese when the request does not select a language', async () => {
    const response = await fetch(baseUrl);

    expect(await response.text()).toBe(
      'Không tìm thấy tài nguyên được yêu cầu.',
    );
  });

  it('uses the standard Accept-Language header', async () => {
    const response = await fetch(baseUrl, {
      headers: { 'accept-language': 'en' },
    });

    expect(await response.text()).toBe('The requested resource was not found.');
  });

  it('uses the explicit application language header', async () => {
    const response = await fetch(baseUrl, {
      headers: { 'x-lang': 'en' },
    });

    expect(await response.text()).toBe('The requested resource was not found.');
  });

  it('lets the query language override the application header', async () => {
    const response = await fetch(`${baseUrl}?lang=en`, {
      headers: { 'x-lang': 'vi' },
    });

    expect(await response.text()).toBe('The requested resource was not found.');
  });

  it('falls back to Vietnamese for an unsupported language', async () => {
    const response = await fetch(baseUrl, {
      headers: { 'x-lang': 'fr' },
    });

    expect(await response.text()).toBe(
      'Không tìm thấy tài nguyên được yêu cầu.',
    );
  });
});
