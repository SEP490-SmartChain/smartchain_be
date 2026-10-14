import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Mock3plModule } from './mock3pl.module';
import { Mock3plStore } from './mock3pl.store';

jest.mock('./mock3pl.store');
describe('Mock3pl HTTP contract', () => {
  let app: INestApplication, url: string;
  const previous = process.env['MOCK_CONTROL_TOKEN'];
  beforeAll(async () => {
    process.env['MOCK_CONTROL_TOKEN'] = 'test-control-token';
    const store = jest.mocked(new Mock3plStore());
    store.profile.mockResolvedValue(null);
    store.sequence.mockResolvedValue(1);
    store.shipmentKey.mockImplementation((c, a, p) => `${c}:${a}:${p}`);
    store.create.mockImplementation(async (record) => ({
      record,
      created: true,
    }));
    store.scenarios.mockResolvedValue([]);
    store.label.mockResolvedValue('{}');
    const module = await Test.createTestingModule({ imports: [Mock3plModule] })
      .overrideProvider(Mock3plStore)
      .useValue(store)
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('mock3pl');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => {
    await app.close();
    if (previous === undefined) delete process.env['MOCK_CONTROL_TOKEN'];
    else process.env['MOCK_CONTROL_TOKEN'] = previous;
  });
  const input = {
    scenarioId: 'test',
    accountRef: 'account',
    packageRef: 'parcel',
    weightGram: 1000,
    lengthCm: '10',
    widthCm: '10',
    heightCm: '10',
    codVnd: '0',
  };
  function post(body: unknown, token = 'test-control-token', carrier = 'GHN') {
    return fetch(`${url}/mock3pl/v1/carriers/${carrier}/shipments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-mock-token': token },
      body: JSON.stringify(body),
    });
  }
  it('requires a constant-time validated dev control token', async () => {
    expect((await post(input, 'wrong-token')).status).toBe(401);
  });
  it('validates malformed fields and rejects unknown properties', async () => {
    expect((await post({ ...input, weightGram: -1 })).status).toBe(400);
    expect(
      (await post({ ...input, carrierSecret: 'must-not-be-accepted' })).status,
    ).toBe(400);
    expect((await post(input, 'test-control-token', 'UNKNOWN')).status).toBe(
      400,
    );
  });
  it('returns a normalized simulated label with an authenticated downloadable resource', async () => {
    const response = await post(input);
    expect(response.status).toBe(201);
    const data = (await response.json()) as {
      waybill: string;
      labelPath: string;
      status: string;
    };
    expect(data.status).toBe('CREATED');
    const label = await fetch(`${url}${data.labelPath}`, {
      headers: { 'x-mock-token': 'test-control-token' },
    });
    expect(label.status).toBe(200);
    expect(await label.text()).toContain(data.waybill);
  });
  it('serves a console without embedding the control token', async () => {
    const response = await fetch(`${url}/mock3pl/console`);
    const html = await response.text();
    expect(html).toContain('Tỷ lệ lỗi');
    expect(html).not.toContain('test-control-token');
  });
});
