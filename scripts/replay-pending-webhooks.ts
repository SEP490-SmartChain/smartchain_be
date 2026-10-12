import 'reflect-metadata';
import { Queue } from 'bullmq';
import { PrismaService } from '@smartchain/db';
import {
  FanoutService,
  PrismaWebhookDeliveryRepository,
  WebhookDeliveryConfig,
  WEBHOOK_DELIVERY_QUEUE,
  type WebhookDeliveryJob,
} from '@smartchain/fanout';
import { isEventUuid } from '@smartchain/shared';

export async function replayPendingWebhooks(
  tenantId: string,
  olderThan: Date,
  terminalDeliveryId?: string,
): Promise<number> {
  if (
    process.env['ALLOW_WEBHOOK_REPLAY'] !== '1' ||
    !isEventUuid(tenantId) ||
    !Number.isFinite(olderThan.getTime()) ||
    olderThan.getTime() > Date.now()
  )
    throw new Error('FANOUT.REPLAY_INPUT_INVALID');
  const databaseUrl = process.env['WORKER_DATABASE_URL'];
  const redisUrl = process.env['REDIS_URL'];
  if (!databaseUrl || !redisUrl)
    throw new Error('FANOUT.EXPLICIT_CONNECTIONS_REQUIRED');
  const redis = new URL(redisUrl);
  if (!['redis:', 'rediss:'].includes(redis.protocol))
    throw new Error('FANOUT.INVALID_REDIS_URL');
  const database = new PrismaService({ datasourceUrl: databaseUrl });
  const queue = new Queue<WebhookDeliveryJob>(WEBHOOK_DELIVERY_QUEUE, {
    connection: {
      host: redis.hostname,
      port: Number(redis.port || 6379),
      username: redis.username ? decodeURIComponent(redis.username) : undefined,
      password: redis.password ? decodeURIComponent(redis.password) : undefined,
      db: Number(redis.pathname.slice(1) || 0),
      ...(redis.protocol === 'rediss:' ? { tls: {} } : {}),
    },
  });
  try {
    const roles = await database.$queryRaw<
      Array<{ role: string }>
    >`SELECT current_user AS role`;
    if (roles[0]?.role !== 'orca_worker_app')
      throw new Error('FANOUT.WORKER_ROLE_REQUIRED');
    const config = new WebhookDeliveryConfig();
    const repository = new PrismaWebhookDeliveryRepository(database, config);
    const fanout = new FanoutService(repository, queue, config);
    if (terminalDeliveryId) {
      if (
        process.env['ALLOW_TERMINAL_WEBHOOK_REPLAY'] !== '1' ||
        !isEventUuid(terminalDeliveryId)
      )
        throw new Error('FANOUT.TERMINAL_REPLAY_NOT_ENABLED');
      const existing = await queue.getJob(terminalDeliveryId);
      if (existing) {
        const state = await existing.getState();
        if (!['completed', 'failed'].includes(state))
          throw new Error('FANOUT.JOB_NOT_TERMINAL');
        await existing.remove();
      }
      const job = await repository.resetTerminal(tenantId, terminalDeliveryId);
      await queue.add('deliver', job, config.jobOptions(job.deliveryId));
      return 1;
    }
    return await fanout.replayPending(tenantId, olderThan);
  } finally {
    await queue.close();
    await database.$disconnect();
  }
}

if (require.main === module) {
  void replayPendingWebhooks(
    process.env['REPLAY_TENANT_ID'] ?? '',
    new Date(process.env['REPLAY_OLDER_THAN'] ?? ''),
    process.env['REPLAY_TERMINAL_DELIVERY_ID'],
  )
    .then((count) => console.log(`FANOUT.REPLAY_SCHEDULED=${count}`))
    .catch(() => {
      console.error(
        'FANOUT.REPLAY_FAILED: check explicit connections, scope, cutoff and replay flags.',
      );
      process.exitCode = 1;
    });
}
