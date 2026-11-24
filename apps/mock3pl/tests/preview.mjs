import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';

// Standalone simulator rehearsal. This receiver is test evidence, never the ORCA API.
const name = `orca-preview-${randomUUID()}`;
const port = Number(process.env.MOCK_PREVIEW_PORT ?? 3310);
const token = 'orca-local-review';
const secret = randomUUID();
const callbacks = [];
let child;
let stopping = false;
const receiver = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/received') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ receiver: 'TEST_ONLY_NOT_ORCA', callbacks }));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/callback') {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 65536) {
      res.writeHead(413).end();
      return;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString();
  const signature = createHmac('sha256', secret)
    .update(`${req.headers['x-mock-timestamp']}.${raw}`)
    .digest('hex');
  if (req.headers['x-mock-signature'] !== signature) {
    res.writeHead(401).end();
    return;
  }
  try {
    const event = JSON.parse(raw);
    if (!callbacks.some((item) => item.eventId === event.eventId))
      callbacks.push(event);
    if (callbacks.length > 1000) callbacks.shift();
  } catch {
    res.writeHead(400).end();
    return;
  }
  res.setHeader('content-type', 'application/json');
  res.end('{}');
});
async function stop() {
  if (stopping) return;
  stopping = true;
  child?.kill();
  receiver.close();
  try {
    execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  } catch {
    // The disposable container can already be gone after an engine or startup failure.
  }
}
process.on('SIGINT', () => {
  void stop().then(() => process.exit(0));
});
process.on('SIGTERM', () => {
  void stop().then(() => process.exit(0));
});
try {
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '-d',
      '--name',
      name,
      '-p',
      '127.0.0.1::6379',
      'redis:7-alpine',
    ],
    { stdio: 'pipe' },
  );
  const redisPort = execFileSync('docker', ['port', name, '6379/tcp'], {
    encoding: 'utf8',
  })
    .trim()
    .split(':')
    .at(-1);
  await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${receiver.address().port}`;
  child = spawn(process.execPath, [resolve('dist/apps/mock3pl/main.cjs')], {
    stdio: 'inherit',
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      NODE_ENV: 'development',
      PORT: String(port),
      MOCK_HOST: '127.0.0.1',
      MOCK_AUTO_TRACKING: 'false',
      MOCK_REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
      MOCK_CONTROL_TOKEN: token,
      MOCK_CALLBACK_URL: origin + '/callback',
      MOCK_CALLBACK_SECRET: secret,
      MOCK_CALLBACK_ALLOWED_ORIGINS: origin,
    },
  });
  child.on('exit', () => {
    void stop();
  });
  const info = {
    url: `http://127.0.0.1:${port}/mock3pl/console`,
    token,
    scenario: 'review',
    callbackAudit: origin + '/received',
    container: name,
    pid: process.pid,
  };
  writeFileSync(
    resolve('../.tmp/shipping-preview.json'),
    JSON.stringify(info, null, 2),
  );
  console.log(JSON.stringify(info));
} catch (error) {
  await stop();
  throw error;
}
