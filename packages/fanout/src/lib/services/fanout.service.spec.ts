import { Queue } from 'bullmq';
import { FanoutService } from './fanout.service';
import { WebhookDeliveryConfig } from '../config/webhook-delivery.config';
import {
  WebhookDeliveryRepository,
  type WebhookDeliveryJob,
} from '../repositories/webhook-delivery.repository';

describe('FanoutService poller lifecycle', () => {
  const original = process.env['FANOUT_POLLER_ENABLED'];
  afterEach(() => {
    if (original === undefined) delete process.env['FANOUT_POLLER_ENABLED'];
    else process.env['FANOUT_POLLER_ENABLED'] = original;
    jest.useRealTimers();
  });
  it.each(['true', 'false'])(
    'uses explicit poller config %s even in a Jest process',
    (value) => {
      jest.useFakeTimers();
      process.env['FANOUT_POLLER_ENABLED'] = value;
      const service = new FanoutService(
        {} as WebhookDeliveryRepository,
        {} as Queue<WebhookDeliveryJob>,
        new WebhookDeliveryConfig(),
      );
      service.onApplicationBootstrap();
      expect(jest.getTimerCount()).toBe(value === 'true' ? 1 : 0);
      service.onApplicationShutdown();
      expect(jest.getTimerCount()).toBe(0);
    },
  );
  it('rejects malformed configuration rather than silently disabling delivery', () => {
    process.env['FANOUT_POLLER_ENABLED'] = 'typo';
    expect(() => new WebhookDeliveryConfig()).toThrow('FANOUT_POLLER_ENABLED');
  });
});
