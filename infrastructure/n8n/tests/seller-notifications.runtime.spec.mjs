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

// Actual pinned n8n nodes, loopback API and SMTP sink. Container has no network.
const base = 'http://127.0.0.1:18080',
  token = 'Bearer synthetic-owner-only',
  edgeToken = 'Bearer synthetic-machine-only',
  secret = 'synthetic-SS1035-key-only';
let state;
function notice(family = 'BILLING') {
  const resourceId = randomUUID(),
    topic = family === 'BILLING' ? 'payout.sent' : 'order.on_hold';
  return {
    id: randomUUID(),
    family,
    status: 'PENDING',
    payload: {
      topic,
      resourceId,
      sourceVersion: '1',
      occurredAt: '2026-10-01T00:00:00.000Z',
      notBefore: '2026-10-01T00:00:00.000Z',
      expiresAt: null,
    },
    createdAt: '2026-10-01T00:00:00.000Z',
    link: `https://portal.example.test/${family === 'BILLING' ? 'statements?statementId=' : 'orders?orderId='}${resourceId}`,
    pdfPath:
      family === 'BILLING'
        ? `/api/v1/billing/statements/${resourceId}/pdf`
        : null,
  };
}
function reset(rows, options = {}) {
  state = {
    rows,
    options,
    claims: [],
    outcomes: [],
    emails: [],
    reads: 0,
    pdfs: 0,
    refreshes: 0,
  };
}
function reply(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ success: status < 400, data }));
}
const api = http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/v1/seller-notification-edge/')) {
    if (req.headers.authorization !== edgeToken) {
      reply(res, 401, {});
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const input = JSON.parse(raw);
    if (req.url.endsWith('/poll')) {
      reply(res, 200, {
        items: state.rows
          .filter(
            (row) => row.family === input.family && row.status === 'PENDING',
          )
          .map((row) => ({ ticket: row.id })),
        nextCursor: null,
      });
      return;
    }
    const row = state.rows.find((item) => item.id === input.ticket);
    if (!row) return reply(res, 404, {});
    if (req.url.endsWith('/claim')) {
      if (row.status !== 'PENDING')
        return reply(res, 200, { shouldSend: false });
      row.status = 'CLAIMED';
      row.claimRef = input.claimRef;
      return reply(res, 200, {
        shouldSend: true,
        notice: {
          ...row,
          shouldSend: true,
          recipient: `${row.id}@example.test`,
        },
        documentBase64:
          row.family === 'BILLING'
            ? Buffer.from('%PDF-1.4\nsynthetic fixture only\n%%EOF').toString(
                'base64',
              )
            : null,
      });
    }
    if (input.claimRef !== row.claimRef) return reply(res, 409, {});
    row.status = input.status;
    return reply(res, 200, { status: row.status });
  }
  if (req.url === '/fixture') {
    const n = state.rows[0],
      event = {
        eventId: n.id,
        topic: n.payload.topic,
        schemaVersion: 1,
        occurredAt: '2026-10-01T00:00:00.000Z',
        tenantId: randomUUID(),
        sentAt: new Date().toISOString(),
        data: structuredClone(n.payload),
      };
    if (state.options.stale) event.sentAt = '2026-10-01T00:00:00.000Z';
    if (state.options.forgedRecipient)
      event.data.recipient = 'attacker@example.test';
    const raw = JSON.stringify(event),
      signature = createHmac('sha256', secret).update(raw).digest('hex');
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
  if (req.headers.authorization !== token || state.options.unauthorized) {
    reply(res, 401, {});
    return;
  }
  if (req.url === '/api/v1/seller-notifications/refresh') {
    state.refreshes++;
    reply(res, 200, { captured: 0, hasMore: false });
    return;
  }
  if (req.url.startsWith('/api/v1/billing/')) {
    state.pdfs++;
    if (
      state.options.pdfFailure ||
      (state.options.pdfFailureFirst &&
        req.url.includes(state.rows[0].payload.resourceId))
    ) {
      reply(res, 503, {});
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="statement.pdf"',
    });
    res.end('%PDF-1.4\nsynthetic fixture only\n%%EOF');
    return;
  }
  if (req.url.startsWith('/api/v1/seller-notifications?family=')) {
    const family = req.url.split('family=')[1];
    reply(res, 200, {
      items: state.rows.filter(
        (n) => n.family === family && n.status === 'PENDING',
      ),
    });
    return;
  }
  const match = req.url.match(
      /^\/api\/v1\/seller-notifications\/([^/]+)(?:\/(claim|outcome))?$/,
    ),
    n = state.rows.find((row) => row.id === match?.[1]);
  if (!n) {
    reply(res, 404, {});
    return;
  }
  if (!match[2]) {
    state.reads++;
    reply(res, 200, n);
    return;
  }
  let raw = '';
  for await (const b of req) raw += b;
  const input = JSON.parse(raw);
  if (match[2] === 'claim') {
    state.claims.push(input);
    if (state.options.conflictFirst && n.id === state.rows[0].id) {
      n.status = 'CLAIMED';
      reply(res, 409, {});
      return;
    }

    if (state.options.suppressed) {
      n.status = 'SUPPRESSED';
      reply(res, 200, {
        ...n,
        shouldSend: false,
        claimRef: null,
        recipient: null,
      });
      return;
    }
    const shouldSend = n.status === 'PENDING';
    if (shouldSend) {
      n.status = 'CLAIMED';
      n.claimRef = input.claimRef;
    }
    if (input.claimRef !== n.claimRef) {
      reply(res, 409, {});
      return;
    }
    if (state.options.claimLost && shouldSend) {
      req.socket.destroy();
      return;
    }
    reply(res, 200, {
      ...n,
      shouldSend,
      recipient: shouldSend ? 'synthetic-owner@example.test' : null,
    });
    return;
  }
  state.outcomes.push(input);
  if (input.claimRef !== n.claimRef) {
    reply(res, 409, {});
    return;
  }
  n.status = input.status;
  if (state.options.outcomeLost && state.outcomes.length === 1) {
    req.socket.destroy();
    return;
  }
  reply(res, 200, n);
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
      NODE_FUNCTION_ALLOW_BUILTIN: 'crypto',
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
test('WF-11 and WF-13 execute with actual n8n, fake API and SMTP only', async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'orca-ss1035-runtime-')),
    workflows = [];
  const edge = (name) => ({ main: [[{ node: name, type: 'main', index: 0 }]] });
  for (const number of ['11', '13']) {
    const original = JSON.parse(
      await readFile(
        new URL(
          `../workflows/orca-wf${number}-seller-notifications.json`,
          import.meta.url,
        ),
      ),
    );
    for (const variant of ['Poll', 'Signed']) {
      const wf = structuredClone(original);
      wf.id = `ss1035${number}${variant}`;
      for (const n of wf.nodes) {
        if (n.parameters.url)
          n.parameters.url = n.parameters.url.replace(
            'https://api.orcaaxis.tech',
            base,
          );
        if (n.type.endsWith('.respondToWebhook')) {
          n.type = 'n8n-nodes-base.noOp';
          n.typeVersion = 1;
          n.parameters = {};
        }
        if (n.type.endsWith('.emailSend'))
          n.parameters.fromEmail = 'fixture@example.test';
      }
      const trigger = wf.nodes.find(
        (n) =>
          n.name ===
          (variant === 'Poll'
            ? 'Recover seller notifications'
            : 'Signed seller notice'),
      );
      trigger.type = 'n8n-nodes-base.manualTrigger';
      trigger.typeVersion = 1;
      trigger.parameters = {};
      const remove =
        variant === 'Poll'
          ? 'Signed seller notice'
          : 'Recover seller notifications';
      wf.nodes = wf.nodes.filter((n) => n.name !== remove);
      delete wf.connections[remove];
      if (variant === 'Signed') {
        wf.nodes.push({
          id: 'fixture-read',
          name: 'Read synthetic fixture',
          type: 'n8n-nodes-base.httpRequest',
          typeVersion: 4.2,
          position: [0, -300],
          parameters: { url: base + '/fixture' },
        });
        wf.nodes.push({
          id: 'fixture-binary',
          name: 'Synthetic raw bytes',
          type: 'n8n-nodes-base.code',
          typeVersion: 2,
          position: [200, -300],
          parameters: {
            jsCode:
              "return $input.all().map(item=>({json:{headers:item.json.headers},binary:{data:{data:Buffer.from(item.json.raw,'utf8').toString('base64'),mimeType:'application/json'}}}));",
          },
        });
        wf.connections['Signed seller notice'] = edge('Read synthetic fixture');
        wf.connections['Read synthetic fixture'] = edge('Synthetic raw bytes');
        wf.connections['Synthetic raw bytes'] = edge('Capture exact raw bytes');
      }
      workflows.push(wf);
    }
    const shared = JSON.parse(
      await readFile(
        new URL(
          `../workflows/orca-wf${number}-shared-seller-notifications.json`,
          import.meta.url,
        ),
      ),
    );
    shared.id = `ss1035${number}Shared`;
    for (const n of shared.nodes) {
      if (n.parameters.url)
        n.parameters.url = n.parameters.url.replace(
          'https://api.orcaaxis.tech',
          base,
        );
      if (n.type.endsWith('.scheduleTrigger')) {
        n.type = 'n8n-nodes-base.manualTrigger';
        n.typeVersion = 1;
        n.parameters = {};
      }
      if (n.type.endsWith('.emailSend'))
        n.parameters.fromEmail = 'fixture@example.test';
    }
    workflows.push(shared);
  }
  const wfFile = path.join(temp, 'workflows.json'),
    credFile = path.join(temp, 'credentials.json');
  await writeFile(wfFile, JSON.stringify(workflows));
  await writeFile(
    credFile,
    JSON.stringify([
      {
        id: 'orca-seller-notification-edge-placeholder',
        name: 'ORCA Seller Notification Edge',
        type: 'httpHeaderAuth',
        data: { name: 'Authorization', value: edgeToken },
      },
      {
        id: 'orca-seller-owner-jwt',
        name: 'ORCA Seller Owner JWT',
        type: 'httpHeaderAuth',
        data: { name: 'Authorization', value: token },
      },
      {
        id: 'orca-wf11-seller-notification-hmac',
        name: 'ORCA WF-11 Webhook HMAC',
        type: 'crypto',
        data: { hmacSecret: secret },
      },
      {
        id: 'orca-wf13-seller-notification-hmac',
        name: 'ORCA WF-13 Webhook HMAC',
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
    const r = await cli(args);
    assert.equal(r.code, 0, r.output);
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
    const r = await cli(['execute', `--id=${id}`]);
    assert.equal(r.code, 0, r.output);
  };
  for (const [number, family] of [
    ['11', 'BILLING'],
    ['13', 'ORDERS'],
  ]) {
    await t.test(
      `shared WF-${number} sends to both scoped owners using one key and skips replay`,
      async () => {
        reset([notice(family), notice(family)]);
        await run(`ss1035${number}Shared`);
        assert.equal(state.emails.length, 2);
        assert.ok(state.rows.every((row) => row.status === 'DELIVERED'));
        for (const row of state.rows) {
          const mail = state.emails.find((item) =>
            item.recipient.includes(row.id),
          );
          assert.ok(mail);
          if (family === 'BILLING')
            assert.match(mail.message, /application\/pdf/);
          else assert.doesNotMatch(mail.message, /application\/pdf/);
        }
        await run(`ss1035${number}Shared`);
        assert.equal(state.emails.length, 2);
      },
    );
    await t.test(
      `WF-${number} recovers two notices, attaches only own PDFs, and skips delivered replay`,
      async () => {
        reset([notice(family), notice(family)]);
        await run(`ss1035${number}Poll`);
        assert.equal(state.emails.length, 2);
        assert.equal(state.outcomes.length, 2);
        assert.ok(state.rows.every((n) => n.status === 'DELIVERED'));
        if (family === 'BILLING') {
          assert.equal(state.pdfs, 2);
          for (const mail of state.emails)
            assert.match(mail.message, /application\/pdf/);
        } else assert.equal(state.pdfs, 0);
        await run(`ss1035${number}Poll`);
        assert.equal(state.emails.length, 2);
      },
    );
    await t.test(
      `WF-${number} verifies signed input and deduplicates webhook replay`,
      async () => {
        reset([notice(family)]);
        await run(`ss1035${number}Signed`);
        assert.equal(state.emails.length, 1);
        await run(`ss1035${number}Signed`);
        assert.equal(state.emails.length, 1);
        assert.equal(state.claims.length, 1);
      },
    );
  }
  for (const option of ['tamper', 'stale', 'forgedRecipient'])
    await t.test(`rejects ${option} before lookup or email`, async () => {
      reset([notice()], { [option]: true });
      await run('ss103511Signed');
      assert.equal(state.reads, 0);
      assert.equal(state.claims.length, 0);
      assert.equal(state.emails.length, 0);
    });
  await t.test(
    'lost claim response never authorizes SMTP on retry',
    async () => {
      reset([notice()], { claimLost: true });
      await run('ss103511Poll');
      assert.equal(state.rows[0].status, 'CLAIMED');
      assert.equal(state.emails.length, 0);
      assert.ok(state.claims.length >= 2);
    },
  );
  await t.test(
    'current-state suppression stops the provider call',
    async () => {
      reset([notice()], { suppressed: true });
      await run('ss103511Poll');
      assert.equal(state.rows[0].status, 'SUPPRESSED');
      assert.equal(state.emails.length, 0);
    },
  );
  await t.test(
    'SMTP accepted with lost acknowledgement becomes UNKNOWN without resending',
    async () => {
      reset([notice()], { smtpLost: true });
      await run('ss103511Poll');
      assert.equal(state.emails.length, 1);
      assert.equal(state.rows[0].status, 'UNKNOWN');
      await run('ss103511Poll');
      assert.equal(state.emails.length, 1);
    },
  );
  await t.test('lost outcome response retries only persistence', async () => {
    reset([notice()], { outcomeLost: true });
    await run('ss103511Poll');
    assert.equal(state.emails.length, 1);
    assert.equal(state.rows[0].status, 'DELIVERED');
    assert.ok(state.outcomes.length >= 2);
  });
  await t.test(
    'a failed PDF keeps its notice pending without blocking another ready document',
    async () => {
      reset([notice(), notice()], { pdfFailureFirst: true });
      await run('ss103511Poll');
      assert.equal(state.rows[0].status, 'PENDING');
      assert.equal(state.rows[1].status, 'DELIVERED');
      assert.equal(state.emails.length, 1);
      assert.equal(state.claims.length, 1);
    },
  );
  await t.test(
    'a conflicting claim is not retried and does not strand a different successful claim',
    async () => {
      reset([notice(), notice()], { conflictFirst: true });
      await run('ss103511Poll');
      assert.equal(state.rows[0].status, 'CLAIMED');
      assert.equal(state.rows[1].status, 'DELIVERED');
      assert.equal(state.emails.length, 1);
      assert.equal(state.claims.length, 2);
    },
  );
});
