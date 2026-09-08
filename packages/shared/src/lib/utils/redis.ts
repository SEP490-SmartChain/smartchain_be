export interface RedisConnectionOptions {
  readonly host: string;
  readonly port: number;
}

export function parseRedisConnection(redisUrl: string): RedisConnectionOptions {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: Number(url.port),
  };
}
