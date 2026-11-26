import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const key = 'synthetic-wf05-runtime-integration-key-only';
const headers = {
  Authorization: `Bearer ${key}`,
  'Content-Type': 'application/json',
};
const webhookPath = '/webhook/orca-wf05-receipt-push';

async function waitFor(predicate, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function smtpSink() {
  const messages = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.write('220 WF05 fixture SMTP\r\n');
    let buffer = '';
    let inData = false;
    let data = '';
    let recipient;
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (
        let index = buffer.indexOf('\r\n');
        index >= 0;
        index = buffer.indexOf('\r\n')
      ) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') {
            messages.push({ recipient, data });
            inData = false;
            socket.write('250 accepted\r\n');
          } else data += line + '\r\n';
        } else if (/^(EHLO|HELO) /.test(line)) socket.write('250 fixture\r\n');
        else if (line.startsWith('RCPT TO:')) {
          recipient = line.slice(8).trim();
          socket.write(
            recipient === '<reject@example.test>'
              ? '550 fixture refusal\r\n'
              : '250 fixture recipient\r\n',
          );
        } else if (line === 'DATA') {
          data = '';
          inData = true;
          socket.write('354 continue\r\n');
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 accepted\r\n');
      }
    });
  });
  return { server, messages };
}

async function startWorkflow(apiOrigin, smtpPort) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'orca-wf05-push-'));
  const workflow = JSON.parse(
    await readFile(
      new URL(
        '../workflows/orca-wf05-webhook-asn-received.json',
        import.meta.url,
      ),
    ),
  );
  const env = {
    ...process.env,
    N8N_USER_FOLDER: temp,
    N8N_PORT: '5678',
    N8N_LISTEN_ADDRESS: '0.0.0.0',
    N8N_ENCRYPTION_KEY: 'synthetic-wf05-encryption-key-for-local-use',
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    N8N_TEMPLATES_ENABLED: 'false',
    N8N_SECURE_COOKIE: 'false',
    N8N_RUNNERS_ENABLED: 'true',
    N8N_RUNNERS_MODE: 'internal',
  };
  let server;
  let logs = '';
  const close = async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill('SIGTERM');
      const timeout = setTimeout(() => server.kill('SIGKILL'), 5000).unref();
      await exited;
      clearTimeout(timeout);
    }
    await rm(temp, { recursive: true, force: true });
  };
  try {
    for (const node of workflow.nodes) {
      if (node.parameters.url) {
        assert.match(
          node.parameters.url,
          /^https:\/\/api\.orcaaxis\.tech\/api\/v1\/asn-notification-edge\//,
        );
        node.parameters.url = node.parameters.url.replace(
          'https://api.orcaaxis.tech',
          apiOrigin,
        );
      }
      if (node.type.endsWith('.emailSend'))
        node.parameters.fromEmail = 'fixture@example.test';
    }
    const workflowFile = path.join(temp, 'workflow.json');
    const credentialsFile = path.join(temp, 'credentials.json');
    await writeFile(workflowFile, JSON.stringify([workflow]), { mode: 0o600 });
    await writeFile(
      credentialsFile,
      JSON.stringify([
        {
          id: 'orca-asn-notification-edge-placeholder',
          name: 'ORCA ASN Notification Edge',
          type: 'httpHeaderAuth',
          data: { name: 'Authorization', value: headers.Authorization },
        },
        {
          id: 'orca-smtp-placeholder',
          name: 'ORCA SMTP',
          type: 'smtp',
          data: {
            host: '127.0.0.1',
            port: smtpPort,
            secure: false,
            disableStartTls: true,
            user: '',
            password: '',
          },
        },
      ]),
      { mode: 0o600 },
    );
    for (const args of [
      ['import:credentials', `--input=${credentialsFile}`],
      ['import:workflow', `--input=${workflowFile}`],
      ['publish:workflow', `--id=${workflow.id}`],
    ]) {
      execFileSync('n8n', args, { env, timeout: 60_000, encoding: 'utf8' });
    }
    server = spawn('n8n', ['start'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [server.stdout, server.stderr])
      stream.on('data', (data) => (logs = (logs + data).slice(-6000)));
    await waitFor(async () => {
      if (server.exitCode !== null) throw new Error(logs);
      try {
        const response = await fetch('http://127.0.0.1:5678' + webhookPath, {
          method: 'POST',
        });
        await response.body?.cancel();
        return [401, 403].includes(response.status);
      } catch {
        return false;
      }
    }, 'published n8n webhook');
    return { close, logs: () => logs };
  } catch (error) {
    await close();
    throw error;
  }
}

const acceptancePort = process.env.ORCA_WF05_FIXTURE_API_PORT;
if (acceptancePort !== undefined) {
  const port = Number(acceptancePort);
  assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535);
  const smtp = smtpSink();
  smtp.server.listen(0, '127.0.0.1');
  await once(smtp.server, 'listening');
  const instance = await startWorkflow(
    `http://host.docker.internal:${port}`,
    smtp.server.address().port,
  );
  console.log('WF05_FIXTURE_READY');
  const report = setInterval(() => {
    for (const mail of smtp.messages.splice(0))
      console.log(`WF05_FIXTURE_MAIL ${JSON.stringify(mail)}`);
  }, 100);
  await new Promise((resolve) => process.once('SIGTERM', resolve));
  clearInterval(report);
  await instance.close();
  smtp.server.close();
} else {
  test('authenticated WF-05 production webhook validates batches and isolates claim/SMTP/outcome per ticket', async (t) => {
    const smtp = smtpSink();
    smtp.server.listen(0, '127.0.0.1');
    await once(smtp.server, 'listening');
    t.after(() => smtp.server.close());

    const claims = new Map();
    const outcomes = [];
    const attempts = [];
    let losses = 0;
    const api = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { ticket, claimRef, status } = JSON.parse(Buffer.concat(chunks));
      const send = (code, data) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: code === 200, data }));
      };
      if (req.headers.authorization !== headers.Authorization) return send(401);
      if (req.url.endsWith('/claim')) {
        attempts.push(ticket);
        if (ticket === 'invalid.signature') return send(403);
        if (claims.has(ticket)) return send(200, { shouldSend: false });
        claims.set(ticket, claimRef);
        if (ticket === 'lost.signature') return send(503);
        return send(200, {
          shouldSend: true,
          notice: {
            recipient:
              ticket === 'reject.signature'
                ? 'reject@example.test'
                : 'owner@example.test',
            payload: {
              asnCode: ticket,
              receivedQty: 10,
              acceptedQty: 10,
              quarantinedQty: 0,
              rejectedQty: 0,
            },
          },
        });
      }
      if (claims.get(ticket) !== claimRef) return send(409);
      if (ticket === 'sent.signature' && losses++ === 0) return send(503);
      outcomes.push({ ticket, claimRef, status });
      return send(200, { status });
    });
    api.listen(0, '127.0.0.1');
    await once(api, 'listening');
    t.after(() => api.close());
    const instance = await startWorkflow(
      `http://127.0.0.1:${api.address().port}`,
      smtp.server.address().port,
    );
    t.after(instance.close);
    const push = (body, authorization = headers.Authorization) =>
      fetch('http://127.0.0.1:5678' + webhookPath, {
        method: 'POST',
        headers: { ...headers, Authorization: authorization },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });

    const unauthorized = await push(
      { items: [{ ticket: 'sent.signature' }] },
      'Bearer wrong',
    );
    assert.ok([401, 403].includes(unauthorized.status), instance.logs());
    await unauthorized.body?.cancel();
    for (const body of [
      { items: [] },
      { items: [{ ticket: 'sent.signature', tenantId: 'override' }] },
    ]) {
      const rejected = await push(body);
      assert.equal(rejected.status, 400, instance.logs());
      await rejected.body?.cancel();
    }
    assert.equal(attempts.length, 0);

    const tickets = [
      'lost.signature',
      'invalid.signature',
      'sent.signature',
      'reject.signature',
    ];
    const batch = { items: tickets.map((ticket) => ({ ticket })) };
    const accepted = await push(batch);
    assert.equal(accepted.status, 200, instance.logs());
    assert.deepEqual(await accepted.json(), { accepted: true });
    try {
      await waitFor(() => outcomes.length === 2, 'two persisted outcomes');
    } catch (error) {
      throw new Error(instance.logs(), { cause: error });
    }
    assert.deepEqual(
      outcomes.map(({ ticket, status }) => [ticket, status]),
      [
        ['sent.signature', 'DELIVERED'],
        ['reject.signature', 'UNKNOWN'],
      ],
    );
    assert.ok(
      outcomes.every(({ ticket, claimRef }) => claims.get(ticket) === claimRef),
    );
    assert.equal(smtp.messages.length, 1);
    assert.equal(smtp.messages[0].recipient, '<owner@example.test>');
    assert.match(smtp.messages[0].data, /sent\.signature/);

    const replay = await push(batch);
    assert.equal(replay.status, 200);
    await replay.body?.cancel();
    await waitFor(
      () =>
        attempts.filter((ticket) => ticket === 'reject.signature').length === 2,
      'batch replay',
    );
    assert.equal(smtp.messages.length, 1);
    assert.equal(outcomes.length, 2);
  });
}
