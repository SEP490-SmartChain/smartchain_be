import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Run in the pinned n8n container with --network none. Only triggers, response transport,
// and API/from addresses change; HMAC, verifier, claim/SMTP/outcome business nodes are unchanged.
const base = 'http://127.0.0.1:18080',
  token = 'synthetic-notification-key-only',
  secret = 'synthetic-wf05-hmac-only';
let state;
const notice = () => ({
  id: randomUUID(),
  status: 'PENDING',
  payload: {
    asnId: randomUUID(),
    asnCode: `ASN-${randomUUID()}`,
    receiptId: randomUUID(),
    reviewId: randomUUID(),
    receiptVersion: 5,
    receivedQty: 5,
    acceptedQty: 3,
    quarantinedQty: 1,
    rejectedQty: 1,
  },
});
function reset(rows, options = {}) {
  state = { rows, options, claims: [], outcomes: [], emails: [], reads: 0 };
}
function reply(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ success: status < 400, data }));
}
const api = http.createServer(async (req, res) => {
  if (req.url === '/fixture') {
    const n = state.rows[0];
    const event = {
      eventId: n.id,
      topic: 'asn.received',
      schemaVersion: 1,
      occurredAt: '2026-10-01T00:00:00.000Z',
      tenantId: randomUUID(),
      sentAt: new Date().toISOString(),
      data: n.payload,
    };
    if (state.options.stale) event.sentAt = '2026-10-01T00:00:00.000Z';
    if (state.options.forgedRecipient)
      event.data = { ...event.data, recipient: 'attacker@example.test' };
    const raw = JSON.stringify(event);
    const signature = createHmac('sha256', secret).update(raw).digest('hex');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        raw,
        headers: {
          'x-orca-event-id': n.id,
          'x-orca-signature': `sha256=${state.options.tamper ? '0'.repeat(64) : signature}`,
        },
      }),
    );
    return;
  }
  if (req.headers['x-api-key'] !== token || state.options.unauthorized) {
    reply(res, 401, {});
    return;
  }
  if (req.url === '/api/v1/integrations/asn-notifications') {
    reply(res, 200, {
      items: state.rows.filter((n) => n.status === 'PENDING'),
    });
    return;
  }
  const match = req.url.match(
    /^\/api\/v1\/integrations\/asn-notifications\/([^/]+)(?:\/(claim|outcome))?$/,
  );
  const row = state.rows.find((n) => n.id === match?.[1]);
  if (!row) {
    reply(res, 404, {});
    return;
  }
  if (!match[2]) {
    state.reads++;
    reply(res, 200, row);
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const input = JSON.parse(raw);
  if (match[2] === 'claim') {
    state.claims.push(input);
    if (row.status === 'PENDING') {
      Object.assign(row, {
        status: 'CLAIMED',
        claimRef: input.claimRef,
        recipient: 'owner@example.test',
      });
      if (state.options.claimLost) {
        res.destroy();
        return;
      }
      reply(res, 200, { ...row, shouldSend: true });
      return;
    }
    if (row.claimRef !== input.claimRef) {
      reply(res, 409, {});
      return;
    }
    reply(res, 200, { ...row, shouldSend: false });
    return;
  }
  state.outcomes.push(input);
  assert.equal(input.claimRef, row.claimRef);
  assert.ok(['DELIVERED', 'UNKNOWN', 'FAILED'].includes(input.status));
  row.status = input.status;
  if (state.options.outcomeLost && state.outcomes.length === 1) res.destroy();
  else reply(res, 200, row);
});
const smtp = net.createServer((socket) => {
  socket.setEncoding('utf8');
  socket.write('220 test ESMTP\r\n');
  let buffer = '',
    inData = false,
    message = '',
    recipient = '';
  socket.on('data', (chunk) => {
    buffer += chunk;
    while (buffer.includes('\r\n')) {
      const end = buffer.indexOf('\r\n'),
        line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (inData) {
        if (line === '.') {
          state.emails.push({ recipient, message });
          inData = false;
          if (state.options.smtpLost) socket.destroy();
          else socket.write('250 accepted\r\n');
        } else message += line + '\r\n';
      } else if (/^EHLO|^HELO/.test(line)) socket.write('250 test\r\n');
      else if (line.startsWith('RCPT TO:')) {
        recipient = line.slice(8);
        socket.write(
          state.options.reject ? '550 test rejected\r\n' : '250 accepted\r\n',
        );
      } else if (line === 'DATA') {
        inData = true;
        socket.write('354 continue\r\n');
      } else if (line === 'QUIT') {
        socket.end('221 bye\r\n');
      } else socket.write('250 accepted\r\n');
    }
  });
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
  child.stdout.on('data', (b) => (output += b));
  child.stderr.on('data', (b) => (output += b));
  const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
  const [code, signal] = await once(child, 'exit');
  clearTimeout(timer);
  assert.equal(signal, null, 'n8n CLI timed out');
  return { code, output };
}
test('WF-05 business nodes execute on the actual n8n runtime', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'orca-wf05-runtime-'));
  const original = JSON.parse(
    await readFile(
      new URL('../workflows/orca-wf05-asn-received.json', import.meta.url),
    ),
  );
  const poll = structuredClone(original),
    signed = structuredClone(original);
  poll.id = 'wf05PollFixture';
  signed.id = 'wf05SignedFixture';
  for (const wf of [poll, signed])
    for (const n of wf.nodes) {
      if (n.parameters.url)
        n.parameters.url = n.parameters.url.replace(
          'https://api.orcaaxis.tech',
          base,
        );
      if (n.type === 'n8n-nodes-base.respondToWebhook') {
        n.type = 'n8n-nodes-base.noOp';
        n.typeVersion = 1;
        n.parameters = {};
      }
      if (n.type === 'n8n-nodes-base.emailSend')
        n.parameters.fromEmail = 'fixture@example.test';
    }
  const trigger = poll.nodes.find(
    (n) => n.name === 'Recover pending seller notices',
  );
  trigger.type = 'n8n-nodes-base.manualTrigger';
  trigger.typeVersion = 1;
  trigger.parameters = {};
  poll.nodes = poll.nodes.filter((n) => n.name !== 'Signed ASN event');
  delete poll.connections['Signed ASN event'];
  const web = signed.nodes.find((n) => n.name === 'Signed ASN event');
  web.type = 'n8n-nodes-base.manualTrigger';
  web.typeVersion = 1;
  web.parameters = {};
  signed.nodes = signed.nodes.filter(
    (n) => n.name !== 'Recover pending seller notices',
  );
  delete signed.connections['Recover pending seller notices'];
  signed.nodes.push({
    id: 'fixture-read',
    name: 'Read synthetic signed fixture',
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: [0, -300],
    parameters: { url: base + '/fixture' },
  });
  signed.nodes.push({
    id: 'fixture-binary',
    name: 'Webhook raw binary fixture',
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [200, -300],
    parameters: {
      jsCode:
        "return $input.all().map(item=>({json:{headers:item.json.headers},binary:{data:{data:Buffer.from(item.json.raw,'utf8').toString('base64'),mimeType:'application/json'}}}));",
    },
  });
  const edge = (name) => ({ main: [[{ node: name, type: 'main', index: 0 }]] });
  signed.connections['Signed ASN event'] = edge(
    'Read synthetic signed fixture',
  );
  signed.connections['Read synthetic signed fixture'] = edge(
    'Webhook raw binary fixture',
  );
  signed.connections['Webhook raw binary fixture'] = edge(
    'Capture raw event bytes',
  );
  const wfFile = path.join(temp, 'workflow.json'),
    credFile = path.join(temp, 'credentials.json');
  await writeFile(wfFile, JSON.stringify([poll, signed]));
  await writeFile(
    credFile,
    JSON.stringify([
      {
        id: 'orca-asn-notification-api-key',
        name: 'ORCA ASN Notification API Key',
        type: 'httpHeaderAuth',
        data: { name: 'X-Api-Key', value: token },
      },
      {
        id: 'orca-asn-webhook-hmac',
        name: 'ORCA ASN Webhook HMAC',
        type: 'crypto',
        data: { hmacSecret: secret },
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
    ['import:credentials', `--input=${credFile}`],
    ['import:workflow', `--input=${wfFile}`],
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
  const run = async (id) => {
    const result = await cli(['execute', `--id=${id}`]);
    assert.equal(result.code, 0, result.output);
  };
  await t.test(
    'recovers two pending notices independently then skips delivered replay',
    async () => {
      reset([notice(), notice()]);
      await run(poll.id);
      assert.equal(state.emails.length, 2);
      assert.equal(state.outcomes.length, 2);
      assert.equal(
        state.rows.every((n) => n.status === 'DELIVERED'),
        true,
      );
      await run(poll.id);
      assert.equal(state.emails.length, 2);
    },
  );
  await t.test(
    'verifies raw HMAC using credential and delivers one old event, with duplicate skipped',
    async () => {
      reset([notice()]);
      await run(signed.id);
      assert.equal(state.emails.length, 1);
      assert.equal(state.rows[0].status, 'DELIVERED');
      await run(signed.id);
      assert.equal(state.emails.length, 1);
      assert.equal(state.claims.length, 1);
    },
  );
  for (const option of ['tamper', 'stale', 'forgedRecipient'])
    await t.test(
      `rejects ${option} before authenticated lookup or send`,
      async () => {
        reset([notice()], { [option]: true });
        await run(signed.id);
        assert.equal(state.reads, 0);
        assert.equal(state.claims.length, 0);
        assert.equal(state.emails.length, 0);
      },
    );
  await t.test('lost claim response is replayed without sending', async () => {
    reset([notice()], { claimLost: true });
    await run(poll.id);
    assert.equal(state.rows[0].status, 'CLAIMED');
    assert.equal(state.emails.length, 0);
    assert.ok(state.claims.length >= 2);
  });
  await t.test(
    'SMTP accepted then lost response is UNKNOWN and never auto-resends',
    async () => {
      reset([notice()], { smtpLost: true });
      await run(poll.id);
      assert.equal(state.emails.length, 1);
      assert.equal(state.rows[0].status, 'UNKNOWN');
      await run(poll.id);
      assert.equal(state.emails.length, 1);
    },
  );
  await t.test(
    'SMTP rejection is recorded conservatively without retrying SMTP',
    async () => {
      reset([notice()], { reject: true });
      await run(poll.id);
      assert.equal(state.rows[0].status, 'UNKNOWN');
      assert.equal(state.emails.length, 0);
    },
  );
  await t.test(
    'lost outcome response retries persistence without another SMTP request',
    async () => {
      reset([notice()], { outcomeLost: true });
      await run(poll.id);
      assert.equal(state.rows[0].status, 'DELIVERED');
      assert.equal(state.emails.length, 1);
      assert.ok(state.outcomes.length >= 2);
    },
  );
});
