// Executed only inside the disposable n8n container by the API acceptance test.
// Credentials below are synthetic fixtures; the edge never receives database access.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

assert.equal(process.env.SS1035_EDGE, '1');
assert.ok(!Object.keys(process.env).some((name) => /DATABASE_URL/.test(name)));
const origin = new URL(process.env.SS1035_API_ORIGIN);
assert.equal(origin.hostname, 'host.docker.internal');
assert.equal(origin.protocol, 'http:');
const temp = await mkdtemp(path.join(os.tmpdir(), 'ss1035-edge-'));
const password = 'SS1035-Synthetic-Login-Only!';
const workflows = [];
const email = process.env.SS1035_EMAIL;
assert.match(email, /^[a-z0-9-]+@example\.test$/);
try {
  for (const number of ['11', '13']) {
    const wf = JSON.parse(
      await readFile(
        new URL(
          `../workflows/orca-wf${number}-seller-notifications.json`,
          import.meta.url,
        ),
      ),
    );
    wf.id = `ss1035Connected${number}`;
    for (const node of wf.nodes) {
      if (node.parameters.url)
        node.parameters.url = node.parameters.url.replace(
          'https://api.orcaaxis.tech',
          origin.origin,
        );
      if (node.type.endsWith('.emailSend'))
        node.parameters.fromEmail = 'notifications@example.test';
    }
    const trigger = wf.nodes.find(
      (node) => node.name === 'Recover seller notifications',
    );
    trigger.type = 'n8n-nodes-base.manualTrigger';
    trigger.typeVersion = 1;
    trigger.parameters = {};
    wf.nodes = wf.nodes.filter((node) => node.name !== 'Signed seller notice');
    delete wf.connections['Signed seller notice'];
    workflows.push(wf);
  }
  const credentials = [
    {
      id: 'orca-seller-login',
      name: 'ORCA Seller Login',
      type: 'httpCustomAuth',
      data: { json: JSON.stringify({ body: { email, password } }) },
    },
    ...['11', '13'].map((number) => ({
      id: `orca-wf${number}-seller-notification-hmac`,
      name: `ORCA WF-${number} Webhook HMAC`,
      type: 'crypto',
      data: { hmacSecret: 'synthetic-unused-poll-key' },
    })),
    {
      id: 'orca-smtp-placeholder',
      name: 'ORCA SMTP',
      type: 'smtp',
      data: {
        host: 'host.docker.internal',
        port: Number(process.env.SS1035_SMTP_PORT),
        secure: false,
        disableStartTls: true,
        user: '',
        password: '',
      },
    },
  ];
  const wfFile = path.join(temp, 'workflows.json'),
    credFile = path.join(temp, 'credentials.json');
  await writeFile(wfFile, JSON.stringify(workflows), { mode: 0o600 });
  await writeFile(credFile, JSON.stringify(credentials), { mode: 0o600 });
  async function cli(args) {
    const child = spawn('n8n', args, {
      env: {
        ...process.env,
        N8N_USER_FOLDER: temp,
        N8N_ENCRYPTION_KEY: 'synthetic-isolated-acceptance-key',
        N8N_DIAGNOSTICS_ENABLED: 'false',
        N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
        N8N_RUNNERS_ENABLED: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
    try {
      const [code, signal] = await once(child, 'exit');
      assert.equal(signal, null, 'n8n timed out');
      // Do not print execution data: failed nodes can include tokens or mail content.
      if (process.env.SS1035_EXPECT_DENIED === '1' && args[0] === 'execute') {
        assert.notEqual(code, 0);
        assert.match(output, /SS1035.OWNER_SESSION_REQUIRED/);
      } else {
        const tags = [
          ...new Set(
            output.match(
              /SS1035\.[A-Z_]+|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EACCES|SQLITE_[A-Z_]+|Credential[^\r\n]{0,100}|(?:Error|error):[^\r\n]{0,160}/g,
            ) ?? [],
          ),
        ];
        assert.equal(
          code,
          0,
          `n8n ${args.join(' ')} failed: ${tags
            .join('; ')
            .replaceAll(password, '[redacted]')
            .replaceAll(email, '[synthetic-owner]')
            .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
            .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[jwt]')}`,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }
  await cli(['import:credentials', `--input=${credFile}`]);
  await cli(['import:workflow', `--input=${wfFile}`]);
  for (const wf of workflows) await cli(['execute', `--id=${wf.id}`]);
  console.log(
    JSON.stringify({
      task: 'SS-1035',
      actualN8n: true,
      denied: process.env.SS1035_EXPECT_DENIED === '1',
    }),
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
