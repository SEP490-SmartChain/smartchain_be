import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateWebhookEndpointDto } from './webhook-endpoint.dto';

describe('CreateWebhookEndpointDto', () => {
  const valid = {
    url: 'https://erp.example.com/api/webhooks/smartchain',
    eventTypes: ['order.ingested', 'inventory.low_stock'],
  };

  it('accepts the six Report 3 topics', async () => {
    const dto = plainToInstance(CreateWebhookEndpointDto, valid);
    expect(await validate(dto)).toHaveLength(0);
  });

  it('rejects topics outside the Report 3 closed set', async () => {
    const dto = plainToInstance(CreateWebhookEndpointDto, {
      ...valid,
      eventTypes: ['order.created'],
    });
    const errors = await validate(dto);
    expect(errors.some((error) => error.property === 'eventTypes')).toBe(true);
  });
});
