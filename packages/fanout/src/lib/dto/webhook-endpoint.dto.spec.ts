import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateWebhookEndpointDto,
  ListWebhookEndpointsQueryDto,
} from './webhook-endpoint.dto';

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

describe('ListWebhookEndpointsQueryDto', () => {
  it('accepts undefined/empty includeInactive', async () => {
    const dto = plainToInstance(ListWebhookEndpointsQueryDto, {});
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.includeInactive).toBeUndefined();
  });

  it('transforms "true" to boolean true', async () => {
    const dto = plainToInstance(ListWebhookEndpointsQueryDto, {
      includeInactive: 'true',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.includeInactive).toBe(true);
  });

  it('transforms "false" to boolean false', async () => {
    const dto = plainToInstance(ListWebhookEndpointsQueryDto, {
      includeInactive: 'false',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.includeInactive).toBe(false);
  });

  it('rejects invalid boolean string like "banana" with validation error', async () => {
    const dto = plainToInstance(ListWebhookEndpointsQueryDto, {
      includeInactive: 'banana',
    });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.property === 'includeInactive')).toBe(true);
  });
});
