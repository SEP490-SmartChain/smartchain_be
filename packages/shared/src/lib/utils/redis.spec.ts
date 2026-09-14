import { parseRedisConnection } from './redis';

describe('parseRedisConnection', () => {
  it('should parse standard local redis URL with port', () => {
    const res = parseRedisConnection('redis://localhost:6379');
    expect(res).toEqual({
      host: 'localhost',
      port: 6379,
    });
  });

  it('should default to port 6379 when port is omitted in redis:', () => {
    const res = parseRedisConnection('redis://127.0.0.1');
    expect(res).toEqual({
      host: '127.0.0.1',
      port: 6379,
    });
  });

  it('should default to port 6380 and enable tls when rediss: is used', () => {
    const res = parseRedisConnection('rediss://secure.redis.host');
    expect(res).toEqual({
      host: 'secure.redis.host',
      port: 6380,
      tls: {},
    });
  });

  it('should decode percent-encoded username and password', () => {
    const res = parseRedisConnection(
      'redis://app%2Duser:p%40ss%3Aword@redis.host:6379',
    );
    expect(res.username).toBe('app-user');
    expect(res.password).toBe('p@ss:word');
    expect(res.host).toBe('redis.host');
    expect(res.port).toBe(6379);
  });

  it('should parse database index correctly', () => {
    const res = parseRedisConnection('redis://localhost:6379/3');
    expect(res.db).toBe(3);
  });

  it('should reject invalid protocol', () => {
    expect(() => parseRedisConnection('http://localhost:6379')).toThrow(
      /protocol/,
    );
  });

  it('should reject invalid port number', () => {
    expect(() => parseRedisConnection('redis://localhost:99999')).toThrow(
      /port/,
    );
    expect(() => parseRedisConnection('redis://localhost:0')).toThrow(/port/);
  });

  it('should reject invalid database index', () => {
    expect(() => parseRedisConnection('redis://localhost:6379/abc')).toThrow(
      /database index/,
    );
    expect(() => parseRedisConnection('redis://localhost:6379/-1')).toThrow(
      /database index/,
    );
  });
});
