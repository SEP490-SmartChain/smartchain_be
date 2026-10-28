import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { resolve } from 'node:path';

// Own disposable Redis only; deliberately never reads the project's REDIS_URL or .env.
const container = `orca-s4-redis-${randomUUID()}`;
const token = 'test-mock-control-token',
  secret = 'test-callback-signing-secret';
const callbacks = [];
let child, manualChild;
const receiver = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  const timestamp = req.headers['x-mock-timestamp'];
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${raw}`)
    .digest('hex');
  if (req.headers['x-mock-signature'] !== signature) {
    res.writeHead(401).end();
    return;
  }
  callbacks.push(JSON.parse(raw));
  res.setHeader('content-type', 'application/json');
  res.end('{}');
});
async function wait(predicate, label) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out: ${label}`);
}
async function freePort() {
  const server = createTcpServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}
try {
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '-d',
      '--name',
      container,
      '-p',
      '127.0.0.1::6379',
      'redis:7-alpine',
    ],
    { stdio: 'pipe' },
  );
  const mapping = execFileSync('docker', ['port', container, '6379/tcp'], {
    encoding: 'utf8',
  }).trim();
  const redisPort = Number(mapping.split(':').at(-1));
  assert.ok(redisPort > 0);
  await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
  const callbackOrigin = `http://127.0.0.1:${receiver.address().port}`;
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/mock3pl/v1`;
  child = spawn(process.execPath, [resolve('dist/apps/mock3pl/main.cjs')], {
    env: {
      ...process.env,
      PORT: String(port),
      MOCK_REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
      MOCK_CONTROL_TOKEN: token,
      MOCK_AUTO_TRACKING: 'true',
      MOCK_CALLBACK_SECRET: secret,
      MOCK_CALLBACK_URL: callbackOrigin,
      MOCK_CALLBACK_ALLOWED_ORIGINS: callbackOrigin,
    },
    stdio: 'pipe',
  });
  const scenarioId = `test-${randomUUID()}`;
  const headers = { 'content-type': 'application/json', 'x-mock-token': token };
  async function call(path, method = 'GET', body) {
    const response = await fetch(`${base}/${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    return { status: response.status, data };
  }
  await wait(async () => {
    try {
      return (await call(`counters?scenarioId=${scenarioId}`)).status === 200;
    } catch {
      return false;
    }
  }, 'simulator startup');
  const input = {
    scenarioId,
    accountRef: 'account',
    packageRef: 'parcel',
    weightGram: 1000,
    lengthCm: '10',
    widthCm: '10',
    heightCm: '10',
    codVnd: '100000',
  };
  const creates = await Promise.all(
    Array.from({ length: 20 }, () =>
      call('carriers/GHN/shipments', 'POST', input),
    ),
  );
  assert.ok(creates.every((r) => r.status === 201));
  assert.equal(new Set(creates.map((r) => r.data.waybill)).size, 1);
  assert.equal(
    (
      await call('carriers/GHN/shipments', 'POST', {
        ...input,
        codVnd: '99999',
      })
    ).status,
    409,
  );
  const lookup = () =>
    call(
      `carriers/GHN/shipments?scenarioId=${scenarioId}&accountRef=account&packageRef=parcel`,
    );
  assert.equal((await lookup()).data.found, true);
  await wait(
    () =>
      callbacks.some(
        (e) =>
          e.waybill === creates[0].data.waybill && e.status === 'DELIVERED',
      ),
    'signed tracking',
  );
  const csv = await fetch(
    `${base}/carriers/GHN/settlement?scenarioId=${scenarioId}&batchId=batch`,
    { headers },
  );
  assert.ok((await csv.text()).includes('DELIVERED,100000,19000,0,81000'));
  await call(`carriers/GHTK/profile?scenarioId=${scenarioId}`, 'PUT', {
    errorRate: 1,
  });
  assert.equal(
    (await call('carriers/GHTK/shipments', 'POST', input)).status,
    503,
  );
  await call(`carriers/GHTK/profile?scenarioId=${scenarioId}`, 'PUT', {
    timeoutRate: 1,
    timeoutStage: 'AFTER_COMMIT',
    timeoutMs: 10,
  });
  assert.equal(
    (await call('carriers/GHTK/shipments', 'POST', input)).status,
    408,
  );
  assert.equal(
    (
      await call(
        `carriers/GHTK/shipments?scenarioId=${scenarioId}&accountRef=account&packageRef=parcel`,
      )
    ).data.found,
    true,
  );
  await call('reset', 'POST', { scenarioId });
  assert.equal((await lookup()).data.found, false);
  const manualPort = await freePort();
  manualChild = spawn(
    process.execPath,
    [resolve('dist/apps/mock3pl/main.cjs')],
    {
      env: {
        ...process.env,
        PORT: String(manualPort),
        MOCK_REDIS_URL: `redis://127.0.0.1:${redisPort}/0`,
        MOCK_CONTROL_TOKEN: token,
        MOCK_AUTO_TRACKING: 'false',
      },
      windowsHide: true,
      stdio: 'pipe',
    },
  );
  const manualInput = { ...input, scenarioId: `${scenarioId}-manual` };
  async function manualCall(path, method = 'GET', body) {
    const response = await fetch(
      `http://127.0.0.1:${manualPort}/mock3pl/v1/${path}`,
      {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      },
    );
    return { status: response.status, data: await response.json() };
  }
  await wait(async () => {
    try {
      return (
        (await manualCall(`counters?scenarioId=${manualInput.scenarioId}`))
          .status === 200
      );
    } catch {
      return false;
    }
  }, 'manual simulator startup');
  const manualCreated = await manualCall(
    'carriers/GHN/shipments',
    'POST',
    manualInput,
  );
  assert.equal(manualCreated.status, 201);
  // Both automatic transitions would have elapsed with the default 1000ms interval.
  await new Promise((r) => setTimeout(r, 2600));
  const held = await manualCall(
    `carriers/GHN/shipments?scenarioId=${manualInput.scenarioId}&accountRef=account&packageRef=parcel`,
  );
  assert.equal(held.data.shipment.status, 'CREATED');
  const cancelInput = {
    scenarioId: manualInput.scenarioId,
    accountRef: 'account',
    packageRef: 'parcel',
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const cancelled = await manualCall(
      'carriers/GHN/cancel',
      'POST',
      cancelInput,
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.status, 'CANCELLED');
    assert.equal(cancelled.data.waybill, manualCreated.data.waybill);
  }
  console.log(
    'PASS: real Redis atomic booking, conflict, signed tracking, exact COD, fault, reset, manual hold and idempotent cancellation',
  );
} finally {
  child?.kill();
  manualChild?.kill();
  await new Promise((r) => receiver.close(() => r()));
  try {
    execFileSync('docker', ['stop', container], { stdio: 'pipe' });
  } catch {
    /* No container exists when the engine is unavailable. */
  }
}
