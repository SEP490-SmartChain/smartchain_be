import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Opt-in acceptance against the SS-1099 disposable fixture, inside pinned n8n.
// No database access, external mail transport, project env or production origin.
const enabled = process.env.SS1100_LOCAL_EDGE === '1';
const base = 'http://host.docker.internal:33369/api/v1';
const asnId = '10990000-0000-4000-8000-000000000060';
const recipient = 'rice-owner@ss1099.example.test';

test(
  'WF-05 claims a real fixture notice, delivers locally and skips replay',
  { skip: !enabled },
  async (t) => {
    const token = process.env.SS1100_FIXTURE_TOKEN;
    const eventId = process.env.SS1100_FIXTURE_EVENT_ID;
    const apiKey = process.env.SS1100_FIXTURE_API_KEY;
    assert.ok(
      apiKey && !/\s/.test(apiKey),
      'dedicated fixture notification API key required',
    );
    assert.ok(token && !/\s/.test(token), 'fixture token required');
    assert.match(eventId ?? '', /^[0-9a-f-]{36}$/i);
    assert.ok(
      !['DATABASE_URL', 'PRISMA_DATABASE_URL', 'WORKER_DATABASE_URL'].some(
        (name) => process.env[name],
      ),
      'n8n acceptance must not receive database credentials',
    );
    async function get(route) {
      const res = await fetch(base + route, {
        headers: route.startsWith('/integrations/asn-notifications')
          ? { 'X-Api-Key': apiKey }
          : { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(res.status, 200, `fixture read ${route} failed`);
      const body = await res.json();
      return body.data;
    }
    const before = await get(`/integrations/asn-notifications/${eventId}`);
    assert.equal(before.status, 'PENDING');
    assert.equal(before.payload.asnId, asnId);
    assert.equal(before.payload.asnCode, 'SS1099-RICE-200');
    assert.equal(before.payload.receivedQty, 200);
    assert.equal(before.payload.acceptedQty, 190);
    assert.equal(before.payload.quarantinedQty, 10);
    assert.equal(before.payload.rejectedQty, 0);
    const pending = await get('/integrations/asn-notifications');
    assert.deepEqual(
      pending.items.map((item) => item.id),
      [eventId],
    );
    const stocks = await get('/inventory/stocks');

    const temp = await mkdtemp(path.join(os.tmpdir(), 'ss1100-public-edge-'));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const workflow = JSON.parse(
      await readFile(
        new URL('../workflows/orca-wf05-asn-received.json', import.meta.url),
      ),
    );
    workflow.id = 'ss1100PublicApiFixture';
    for (const node of workflow.nodes) {
      if (node.parameters.url) {
        assert.match(node.parameters.url, /^=?https:\/\/api\.orcaaxis\.tech\//);
        node.parameters.url = node.parameters.url.replace(
          'https://api.orcaaxis.tech/api/v1',
          base,
        );
      }
      if (node.type === 'n8n-nodes-base.emailSend')
        node.parameters.fromEmail = 'fixture@example.test';
    }
    const trigger = workflow.nodes.find(
      (node) => node.name === 'Recover pending seller notices',
    );
    trigger.type = 'n8n-nodes-base.manualTrigger';
    trigger.typeVersion = 1;
    trigger.parameters = {};
    workflow.nodes = workflow.nodes.filter(
      (node) => node.name !== 'Signed ASN event',
    );
    delete workflow.connections['Signed ASN event'];
    const wfFile = path.join(temp, 'workflow.json');
    const credFile = path.join(temp, 'credentials.json');
    await writeFile(wfFile, JSON.stringify([workflow]), { mode: 0o600 });
    await writeFile(
      credFile,
      JSON.stringify([
        {
          id: 'orca-asn-notification-api-key',
          name: 'ORCA ASN Notification API Key',
          type: 'httpHeaderAuth',
          data: { name: 'X-Api-Key', value: apiKey },
        },
        {
          id: 'orca-asn-webhook-hmac',
          name: 'ORCA ASN Webhook HMAC',
          type: 'crypto',
          data: { hmacSecret: 'ss1100-unused-poll-branch-fixture' },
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
      { mode: 0o600 },
    );
    const messages = [];
    const sockets = new Set();
    const smtp = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.setEncoding('utf8');
      socket.write('220 SS1100 local sink ESMTP\r\n');
      let buffer = '',
        inData = false,
        message = '',
        to = '';
      socket.on('data', (chunk) => {
        buffer += chunk;
        while (buffer.includes('\r\n')) {
          const end = buffer.indexOf('\r\n');
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (inData) {
            if (line === '.') {
              messages.push({ to, message });
              inData = false;
              socket.write('250 accepted locally\r\n');
            } else message += line + '\r\n';
          } else if (/^EHLO|^HELO/.test(line)) socket.write('250 local\r\n');
          else if (line.startsWith('RCPT TO:')) {
            to = line.slice(8).trim().toLowerCase();
            socket.write(
              to === `<${recipient}>`
                ? '250 local recipient\r\n'
                : '550 fixture only\r\n',
            );
          } else if (line === 'DATA') {
            inData = true;
            socket.write('354 continue\r\n');
          } else if (line === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('250 accepted\r\n');
        }
      });
    });
    smtp.listen(1025, '127.0.0.1');
    await once(smtp, 'listening');
    t.after(() => {
      for (const socket of sockets) socket.destroy();
      smtp.close();
    });
    const n8nHome = path.join(temp, 'n8n');
    async function cli(args) {
      const child = spawn('n8n', args, {
        env: {
          ...process.env,
          N8N_USER_FOLDER: n8nHome,
          N8N_DIAGNOSTICS_ENABLED: 'false',
          N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
          N8N_RUNNERS_ENABLED: 'false',
          N8N_ENCRYPTION_KEY: 'ss1100-ephemeral-' + encryptionKey,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (bytes) => (output += bytes));
      child.stderr.on('data', (bytes) => (output += bytes));
      const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
      try {
        const [code, signal] = await once(child, 'exit');
        assert.equal(signal, null, 'n8n CLI timed out');
        const safe = output
          .replaceAll(token, '[fixture-token]')
          .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
          .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[jwt]');
        assert.equal(code, 0, `n8n ${args[0]} failed: ${safe.slice(-4000)}`);
      } finally {
        clearTimeout(timer);
      }
    }
    const encryptionKey = randomUUID();
    await cli(['import:credentials', `--input=${credFile}`]);
    await cli(['import:workflow', `--input=${wfFile}`]);
    await cli(['execute', `--id=${workflow.id}`]);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].to, `<${recipient}>`);
    // Decode the quoted-printable text generated by nodemailer.
    const text = messages[0].message
      .replace(/=\r\n/g, '')
      .replace(/=([0-9A-F]{2})/gi, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
    assert.match(text, /SS1099-RICE-200/);
    assert.match(text, /200/);
    assert.match(text, /190/);
    assert.match(text, /10/);
    const delivered = await get(`/integrations/asn-notifications/${eventId}`);
    assert.equal(delivered.status, 'DELIVERED');
    await cli(['execute', `--id=${workflow.id}`]);
    assert.equal(messages.length, 1, 'delivered poll replay must not resend');
    assert.equal(
      (await get('/integrations/asn-notifications')).items.length,
      0,
    );
    assert.deepEqual(
      await get('/inventory/stocks'),
      stocks,
      'integration edge must not write inventory',
    );
    assert.deepEqual(delivered.payload, before.payload);
    t.diagnostic(
      'real API + n8n + local SMTP: DELIVERED; replay=1 email; stock unchanged',
    );
  },
);
