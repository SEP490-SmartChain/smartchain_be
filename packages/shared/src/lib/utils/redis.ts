export interface RedisConnectionOptions {
  readonly host: string;
  readonly port: number;
  readonly username?: string;
  readonly password?: string;
  readonly db?: number;
  readonly tls?: Record<string, unknown>;
}

export function parseRedisConnection(redisUrl: string): RedisConnectionOptions {
  const portMatch = redisUrl.match(/:(\d+)(?:[/?#]|$)/);
  if (portMatch && portMatch[1]) {
    const p = Number(portMatch[1]);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      throw new Error('Invalid Redis port.');
    }
  }

  let url: URL;
  try {
    url = new URL(redisUrl);
  } catch {
    throw new Error('Invalid Redis URL.');
  }

  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error('Redis URL must use redis: or rediss: protocol.');
  }

  const host = url.hostname;
  if (!host) {
    throw new Error('Redis URL missing hostname.');
  }

  const defaultPort = url.protocol === 'rediss:' ? 6380 : 6379;
  const port = url.port ? Number(url.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid Redis port.');
  }

  const username = url.username ? decodeURIComponent(url.username) : undefined;
  const password = url.password ? decodeURIComponent(url.password) : undefined;

  let db: number | undefined;
  if (url.pathname && url.pathname !== '/') {
    const rawDb = url.pathname.replace(/^\//, '');
    const parsedDb = Number(rawDb);
    if (!Number.isInteger(parsedDb) || parsedDb < 0) {
      throw new Error('Invalid Redis database index.');
    }
    db = parsedDb;
  }

  const tls = url.protocol === 'rediss:' ? {} : undefined;

  return {
    host,
    port,
    ...(username !== undefined && { username }),
    ...(password !== undefined && { password }),
    ...(db !== undefined && { db }),
    ...(tls !== undefined && { tls }),
  };
}
