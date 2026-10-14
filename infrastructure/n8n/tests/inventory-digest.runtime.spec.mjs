import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Run inside the pinned n8n image with --network none. Every endpoint and
// credential below is synthetic; only the trigger and URLs of the export change.
const apiBase = 'http://127.0.0.1:18080';
const token = 'Bearer synthetic-seller-test-only';
let state;

function digest(id, channel) {
  return {
    id,
    channel,
    status: 'PENDING',
    recipient: channel === 'EMAIL' ? `${id}@example.test` : `synthetic-${id}`,
    businessDate: '2026-10-14',
    payload: { alerts: [{ lotId: `lot-${id}`, level: 'EXPIRED' }] },
    claimRef: null,
    attempts: 0,
  };
}

function reset(items, options = {}) {
  state = {
    items,
    options,
    reads: 0,
    healthReads: 0,
    inventoryReads: 0,
    claims: [],
    outcomes: [],
    emails: [],
    zalo: [],
  };
}

function respond(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ success: status < 400, data }));
}

const api = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  let input;
  try {
    input = body ? JSON.parse(body) : {};
  } catch {
    respond(res, 400, { code: 'INVALID_JSON' });
    return;
  }
  if (req.url === '/messages') {
    if (req.headers.authorization !== 'Bearer synthetic-zalo-test-only') {
      respond(res, 401, {});
      return;
    }
    state.zalo.push(input);
    if (state.options.zaloResponseLost) res.destroy();
    else if (state.options.zaloReject) respond(res, 503, {});
    else respond(res, 200, { messageId: 'synthetic-provider-receipt' });
    return;
  }
  if (req.url === '/api/health') {
    state.healthReads += 1;
    respond(res, 200, { status: 'ok' });
    return;
  }
  if (req.headers.authorization !== token || state.options.unauthorized) {
    respond(res, 401, { code: 'AUTH.UNAUTHENTICATED' });
    return;
  }
  if (req.url === '/api/v1/inventory/stocks') {
    state.inventoryReads += 1;
    respond(res, 200, [{ id: 'synthetic-stock', availableQty: 8 }]);
    return;
  }
  if (req.url === '/api/v1/inventory/notification-digests') {
    state.reads += 1;
    respond(res, 200, {
      items: state.items.filter((item) => item.status === 'PENDING'),
    });
    return;
  }
  const match = req.url.match(
    /notification-digests\/([^/]+)\/(claim|outcome)$/,
  );
  const row = state.items.find((item) => item.id === match?.[1]);
  if (!row) {
    respond(res, 404, {});
    return;
  }
  if (match[2] === 'claim') {
    state.claims.push(input);
    if (typeof input.claimRef !== 'string' || !input.claimRef) {
      respond(res, 400, { code: 'VALIDATION.INVALID_REQUEST' });
      return;
    }
    if (row.status === 'CLAIMED' && row.claimRef === input.claimRef) {
      respond(res, 200, row);
      return;
    }
    if (row.status !== 'PENDING') {
      respond(res, 409, { code: 'INVENTORY.DIGEST_ALREADY_CLAIMED' });
      return;
    }
    Object.assign(row, {
      status: 'CLAIMED',
      claimRef: input.claimRef,
      attempts: row.attempts + 1,
    });
    if (state.options.claimResponseLost && state.claims.length === 1)
      res.destroy();
    else respond(res, 200, row);
    return;
  }
  state.outcomes.push(input);
  if (
    input.claimRef !== row.claimRef ||
    !['DELIVERED', 'UNKNOWN', 'FAILED'].includes(input.status)
  ) {
    respond(res, 409, {});
    return;
  }
  row.status = input.status;
  if (state.options.outcomeResponseLost && state.outcomes.length === 1)
    res.destroy();
  else respond(res, 200, row);
});

const smtp = net.createServer((socket) => {
  socket.setEncoding('utf8');
  socket.write('220 fixture ESMTP\r\n');
  let buffer = '';
  let inData = false;
  let message = '';
  let recipient = '';
  socket.on('data', (chunk) => {
    buffer += chunk;
    while (buffer.includes('\r\n')) {
      const end = buffer.indexOf('\r\n');
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (inData) {
        if (line === '.') {
          state.emails.push({ recipient, message });
          inData = false;
          socket.write('250 accepted\r\n');
        } else message += `${line}\r\n`;
      } else if (/^EHLO|^HELO/.test(line)) {
        socket.write('250 fixture\r\n');
      } else if (line.startsWith('RCPT TO:')) {
        recipient = line.slice('RCPT TO:'.length);
        socket.write(
          state.options.emailReject ? '550 rejected\r\n' : '250 OK\r\n',
        );
      } else if (line === 'DATA') {
        inData = true;
        socket.write('354 End with dot\r\n');
      } else if (line === 'QUIT') socket.end('221 bye\r\n');
      else socket.write('250 OK\r\n');
    }
  });
  socket.on('error', () => socket.destroy());
});

async function cli(args) {
  const child = spawn('n8n', args, {
    env: {
      ...process.env,
      N8N_DIAGNOSTICS_ENABLED: 'false',
      N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
      N8N_RUNNERS_ENABLED: 'false',
      N8N_ENCRYPTION_KEY: 'synthetic-runtime-test-key-only',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const timeout = setTimeout(() => child.kill('SIGKILL'), 90000);
  const [code, signal] = await once(child, 'exit');
  clearTimeout(timeout);
  assert.equal(signal, null, 'n8n CLI exceeded its timeout');
  return { code, output };
}

test('ORCA workflows execute on the real n8n runtime', async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), 'orca-digest-runtime-'),
  );
  const workflows = await Promise.all(
    ['orca-inventory-digest', 'orca-core-health', 'orca-seller-inventory'].map(
      async (name) =>
        JSON.parse(
          await readFile(new URL(`../workflows/${name}.json`, import.meta.url)),
        ),
    ),
  );
  const workflow = workflows.find(
    (item) => item.id === 'orcaInventoryDigestV1',
  );
  assert.ok(workflow);
  for (const node of workflows.flatMap((item) => item.nodes)) {
    if (node.type === 'n8n-nodes-base.scheduleTrigger') {
      node.type = 'n8n-nodes-base.manualTrigger';
      node.typeVersion = 1;
      node.parameters = {};
    }
    if (node.parameters.url) {
      node.parameters.url = node.parameters.url
        .replace('https://api.orcaaxis.tech', apiBase)
        .replace('https://zalo-adapter.example.invalid', apiBase);
    }
  }
  const workflowFile = path.join(temporary, 'workflow.json');
  const credentialFile = path.join(temporary, 'credentials.json');
  await writeFile(workflowFile, JSON.stringify(workflows));
  await writeFile(
    credentialFile,
    JSON.stringify([
      {
        id: 'orca-seller-jwt',
        name: 'ORCA Seller JWT',
        type: 'httpHeaderAuth',
        data: { name: 'Authorization', value: token },
      },
      {
        id: 'orca-zalo-gateway',
        name: 'ORCA Zalo Gateway',
        type: 'httpHeaderAuth',
        data: {
          name: 'Authorization',
          value: 'Bearer synthetic-zalo-test-only',
        },
      },
      {
        id: 'orca-smtp-placeholder',
        name: 'ORCA SMTP',
        type: 'smtp',
        data: {
          host: '127.0.0.1',
          port: 1025,
          secure: false,
          disableStartTls: true,
          user: '',
          password: '',
        },
      },
    ]),
  );
  for (const args of [
    ['import:credentials', `--input=${credentialFile}`],
    ['import:workflow', `--input=${workflowFile}`],
  ]) {
    const result = await cli(args);
    assert.equal(result.code, 0, result.output);
  }
  api.listen(18080, '127.0.0.1');
  smtp.listen(1025, '127.0.0.1');
  await Promise.all([once(api, 'listening'), once(smtp, 'listening')]);
  t.after(() => {
    api.closeAllConnections();
    api.close();
    smtp.close();
  });
  const execute = () => cli(['execute', `--id=${workflow.id}`]);

  await t.test(
    'executes the health and seller inventory exports with correctly scoped HTTP credentials',
    async () => {
      reset([]);
      const health = await cli(['execute', '--id=orcaCoreHealth']);
      const inventory = await cli(['execute', '--id=orcaSellerInventory']);

      assert.equal(health.code, 0, health.output);
      assert.equal(inventory.code, 0, inventory.output);
      assert.equal(state.healthReads, 1);
      assert.equal(state.inventoryReads, 1);
      assert.ok(inventory.output.includes('synthetic-stock'));
      assert.equal(state.claims.length, 0);
    },
  );

  await t.test(
    'rejects the seller inventory export when its credential is unauthorized',
    async () => {
      reset([], { unauthorized: true });
      const inventory = await cli(['execute', '--id=orcaSellerInventory']);

      assert.notEqual(inventory.code, 0);
      assert.equal(state.inventoryReads, 0);
      assert.equal(state.claims.length, 0);
    },
  );

  await t.test(
    'delivers multiple EMAIL and ZALO items with their own claim and payload',
    async () => {
      reset([
        digest('email-one', 'EMAIL'),
        digest('email-two', 'EMAIL'),
        digest('zalo-one', 'ZALO'),
      ]);
      const result = await execute();

      assert.equal(result.code, 0, result.output);
      assert.deepEqual(
        state.items.map((row) => row.status),
        ['DELIVERED', 'DELIVERED', 'DELIVERED'],
      );
      assert.equal(state.emails.length, 2);
      assert.equal(state.zalo.length, 1);
      assert.equal(state.zalo[0].recipient, 'synthetic-zalo-one');
      assert.deepEqual(JSON.parse(state.zalo[0].message), [
        { lotId: 'lot-zalo-one', level: 'EXPIRED' },
      ]);
      for (const row of state.items) assert.equal(row.attempts, 1);
      assert.ok(state.emails[0].message.includes('lot-email-one'));
      assert.ok(state.emails[1].message.includes('lot-email-two'));

      const replay = await execute();
      assert.equal(replay.code, 0, replay.output);
      assert.equal(state.emails.length, 2);
      assert.equal(state.zalo.length, 1);
    },
  );

  await t.test(
    'retries a lost claim response without a second delivery',
    async () => {
      reset([digest('claim-retry', 'EMAIL')], { claimResponseLost: true });
      const result = await execute();

      assert.equal(result.code, 0, result.output);
      assert.equal(state.items[0].status, 'DELIVERED');
      assert.equal(state.items[0].attempts, 1);
      assert.equal(state.claims.length, 2);
      assert.equal(state.claims[0].claimRef, state.claims[1].claimRef);
      assert.equal(state.emails.length, 1);
    },
  );

  await t.test(
    'records UNKNOWN and does not resend when Zalo accepts but loses its response',
    async () => {
      reset([digest('zalo-uncertain', 'ZALO')], { zaloResponseLost: true });
      const result = await execute();

      assert.equal(result.code, 0, result.output);
      assert.equal(state.items[0].status, 'UNKNOWN');
      assert.equal(
        state.zalo.length,
        1,
        'ambiguous provider sends must never be retried',
      );
      const replay = await execute();
      assert.equal(replay.code, 0, replay.output);
      assert.equal(state.zalo.length, 1);
    },
  );

  await t.test('records UNKNOWN when SMTP rejects the recipient', async () => {
    reset([digest('email-rejected', 'EMAIL')], { emailReject: true });
    const result = await execute();

    assert.equal(result.code, 0, result.output);
    assert.equal(state.items[0].status, 'UNKNOWN');
    assert.equal(state.emails.length, 0);
  });

  await t.test(
    'retries only outcome recording after its response is lost',
    async () => {
      reset([digest('outcome-retry', 'EMAIL')], { outcomeResponseLost: true });
      const result = await execute();

      assert.equal(result.code, 0, result.output);
      assert.equal(state.items[0].status, 'DELIVERED');
      assert.equal(state.outcomes.length, 2);
      assert.deepEqual(state.outcomes[0], state.outcomes[1]);
      assert.equal(state.emails.length, 1);
    },
  );

  await t.test(
    'does not send or claim when seller authentication fails',
    async () => {
      reset([digest('unauthorized', 'EMAIL')], { unauthorized: true });
      const result = await execute();

      assert.notEqual(result.code, 0);
      assert.equal(state.items[0].status, 'PENDING');
      assert.equal(state.claims.length, 0);
      assert.equal(state.emails.length, 0);
      assert.equal(state.zalo.length, 0);
    },
  );

  await t.test(
    'finishes without side effects when there are no pending digests',
    async () => {
      reset([]);
      const result = await execute();

      assert.equal(result.code, 0, result.output);
      assert.equal(state.reads, 1);
      assert.equal(state.claims.length, 0);
      assert.equal(state.outcomes.length, 0);
    },
  );
});
