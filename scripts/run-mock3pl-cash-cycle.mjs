// End-to-end cash cycle for one Mock3PL COD parcel, driven only through public HTTP APIs:
// handover -> Mock3PL delivery -> signed webhook -> settlement CSV -> bank evidence ->
// batch lock (COD_CREDIT) -> weekly statement -> recorded payout transfer.
// UC-88/89/90, UC-125/127/137/140/141, UC-130–134/143; BR-39, BR-60.
//
// The weekly calendar is enforced by PostgreSQL (statement after Monday 06:00, approval and
// transfer from Wednesday, transfer time <= database now()), so the cycle runs in three phases
// that share a state file. No SQL, no trigger bypass and no clock override are used.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STATE_DIR = path.join(ROOT, '.nx', 'cash-cycle');
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const PHASES = ['settle', 'statement', 'payout', 'instant'];
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 180_000;
const BUSINESS_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const BUSINESS_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
// 1x1 PNG: the handover endpoint verifies image magic bytes and checksum.
const HANDOVER_PHOTO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L9AAAAAASUVORK5CYII=',
  'base64',
);
const USAGE = `Usage:
  node scripts/run-mock3pl-cash-cycle.mjs --phase=settle --warehouse=<uuid> --product=<uuid> --ward=<province>:<ward>
  node scripts/run-mock3pl-cash-cycle.mjs --phase=settle --warehouse=<uuid> [--shipment=<uuid>]
  node scripts/run-mock3pl-cash-cycle.mjs --phase=settle --run=<runId>   (resume)
  node scripts/run-mock3pl-cash-cycle.mjs --phase=statement --run=<runId>
  node scripts/run-mock3pl-cash-cycle.mjs --phase=payout --run=<runId>
  node scripts/run-mock3pl-cash-cycle.mjs --phase=instant --run=<runId>   (on-demand steps 7-8 now)
See scripts/README-mock3pl-cash-cycle.md for environment variables and timing.`;

class CashCycleError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new CashCycleError(code, message, details);
}

function parseArgs(argv) {
  const values = {};
  for (const arg of argv) {
    const match = /^--(phase|run|warehouse|shipment|product|ward)=(.+)$/.exec(
      arg,
    );
    if (!match || values[match[1]] !== undefined)
      fail('CASH_CYCLE.USAGE', USAGE);
    values[match[1]] = match[2];
  }
  if (!PHASES.includes(values.phase)) fail('CASH_CYCLE.USAGE', USAGE);
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (values.phase === 'settle' && values.run) {
    // Resume a stopped settle run from its state file; finished steps are skipped.
    if (
      !/^[a-f0-9]{12}$/.test(values.run) ||
      values.warehouse ||
      values.shipment ||
      values.product ||
      values.ward
    )
      fail('CASH_CYCLE.USAGE', USAGE);
  } else if (values.phase === 'settle') {
    if (!values.warehouse || !uuid.test(values.warehouse))
      fail('CASH_CYCLE.USAGE', USAGE);
    if (values.shipment && !uuid.test(values.shipment))
      fail('CASH_CYCLE.USAGE', USAGE);
    // Either reuse a booked waybill (--shipment) or prepare a new COD parcel (--product + --ward).
    const prepares = Boolean(values.product || values.ward);
    if (
      prepares &&
      (values.shipment ||
        !values.product ||
        !uuid.test(values.product) ||
        !/^[0-9]{1,20}:[0-9]{1,20}$/.test(values.ward ?? ''))
    )
      fail('CASH_CYCLE.USAGE', USAGE);
  } else if (
    !values.run ||
    !/^[a-f0-9]{12}$/.test(values.run) ||
    values.warehouse ||
    values.shipment ||
    values.product ||
    values.ward
  )
    fail('CASH_CYCLE.USAGE', USAGE);
  return values;
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) fail('CASH_CYCLE.ENV_MISSING', `Set ${name}.`);
  return value;
}

// Refuse anything but a local stack: this script creates real business effects.
function loopbackUrl(name, fallback) {
  const raw = process.env[name] ?? fallback;
  const url = new URL(raw);
  if (
    !LOOPBACK_HOSTS.includes(url.hostname) ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    fail('CASH_CYCLE.LOOPBACK_REQUIRED', `${name} must be a loopback URL.`);
  return raw.replace(/\/+$/, '');
}

function loadConfig() {
  return {
    apiUrl: loopbackUrl('CASH_CYCLE_API_URL', 'http://localhost:3000/api'),
    mockUrl: loopbackUrl(
      'CASH_CYCLE_MOCK3PL_URL',
      'http://localhost:3100/mock3pl',
    ),
    password: requiredEnv('CASH_CYCLE_PASSWORD'),
    warehouseEmail:
      process.env['CASH_CYCLE_WAREHOUSE_EMAIL'] ?? 'whstaff@orca.test',
    opsEmail: process.env['CASH_CYCLE_OPS_EMAIL'] ?? 'ops@orca.test',
    managerEmail:
      process.env['CASH_CYCLE_MANAGER_EMAIL'] ?? 'manager@orca.test',
    sellerEmail: process.env['CASH_CYCLE_SELLER_EMAIL'] ?? 'owner@orca.test',
    codVnd: process.env['CASH_CYCLE_COD_VND'] ?? '150000',
    accountantEmail:
      process.env['CASH_CYCLE_ACCOUNTANT_EMAIL'] ?? 'accountant@orca.test',
    ownerEmail: process.env['CASH_CYCLE_OWNER_EMAIL'],
  };
}

function statePath(runId) {
  return path.join(STATE_DIR, `${runId}.json`);
}

function readState(runId) {
  try {
    return JSON.parse(readFileSync(statePath(runId), 'utf8'));
  } catch (cause) {
    throw new CashCycleError(
      'CASH_CYCLE.STATE_MISSING',
      `No state for run ${runId}; start with --phase=settle.`,
      { cause: cause instanceof Error ? cause.message : String(cause) },
    );
  }
}

// State holds identifiers and amounts only; tokens and passwords are never persisted.
function saveState(state) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(statePath(state.runId), JSON.stringify(state, null, 2) + '\n', {
    mode: 0o600,
  });
}

function log(step, message) {
  console.log(`[${step}] ${message}`);
}

async function parseEnvelope(response, method, route) {
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    fail(
      'CASH_CYCLE.NON_JSON_RESPONSE',
      `${method} ${route} returned non-JSON.`,
      {
        status: response.status,
      },
    );
  }
  if (!response.ok || body?.success !== true)
    fail(
      body?.error?.code ?? 'CASH_CYCLE.HTTP_ERROR',
      `${method} ${route} failed with HTTP ${response.status}.`,
      { status: response.status, message: body?.error?.message },
    );
  return body;
}

function client(config) {
  async function call(
    token,
    method,
    route,
    { json, form, query, headers: extra } = {},
  ) {
    const url = new URL(`${config.apiUrl}${route}`);
    for (const [key, value] of Object.entries(query ?? {}))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const headers = { 'x-lang': 'en', ...extra };
    if (token) headers.authorization = `Bearer ${token}`;
    let body;
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form) body = form;
    const response = await fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(30_000),
    });
    return parseEnvelope(response, method, route);
  }
  return {
    async login(email) {
      return (await this.session(email)).token;
    },
    async session(email) {
      const body = await call(undefined, 'POST', '/v1/auth/login', {
        json: { email, password: config.password },
      });
      const token = body.data?.accessToken;
      const userId = body.data?.user?.userId ?? body.data?.userId;
      if (typeof token !== 'string')
        fail(
          'CASH_CYCLE.LOGIN_FAILED',
          `Login returned no token for ${email}.`,
        );
      return { token, userId };
    },
    data: async (...args) => (await call(...args)).data,
    page: async (...args) => {
      const data = (await call(...args)).data;
      return Array.isArray(data) ? data : (data?.items ?? []);
    },
  };
}

function mockClient(config, token, scenarioId) {
  async function call(method, route, json, query = {}) {
    const url = new URL(`${config.mockUrl}${route}`);
    url.searchParams.set('scenarioId', scenarioId);
    for (const [key, value] of Object.entries(query))
      url.searchParams.set(key, value);
    const response = await fetch(url, {
      method,
      headers: {
        'x-mock-token': token,
        ...(json ? { 'content-type': 'application/json' } : {}),
      },
      body: json ? JSON.stringify({ scenarioId, ...json }) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok)
      fail('CASH_CYCLE.MOCK3PL_ERROR', `Mock3PL ${method} ${route} failed.`, {
        status: response.status,
      });
    return response;
  }
  return {
    async knows(waybill) {
      const url = new URL(
        `${config.mockUrl}/v1/tracking/${encodeURIComponent(waybill)}`,
      );
      url.searchParams.set('scenarioId', scenarioId);
      const response = await fetch(url, {
        headers: { 'x-mock-token': token },
        signal: AbortSignal.timeout(30_000),
      });
      await response.body?.cancel();
      return response.ok;
    },
    json: async (method, route, json) =>
      (await call(method, route, json)).json(),
    text: async (route, query) =>
      (await call('GET', route, undefined, query)).text(),
  };
}

async function poll(label, read, isDone) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (isDone(last)) return last;
    await delay(POLL_INTERVAL_MS);
  }
  fail('CASH_CYCLE.TIMEOUT', `${label} did not finish in time.`, { last });
}

function businessTime(date) {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: BUSINESS_TIME_ZONE,
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(date);
}

// Next Monday 06:00 Asia/Ho_Chi_Minh after `from`; matches the payout-monday cron.
function nextStatementRun(from) {
  const local = new Date(from.getTime() + BUSINESS_UTC_OFFSET_MS);
  const daysAhead = (8 - local.getUTCDay()) % 7 || 7;
  const monday = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate() + daysAhead,
    6,
  );
  return new Date(monday - BUSINESS_UTC_OFFSET_MS);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function syntheticPdf(runId, statementId) {
  return Buffer.from(
    `%PDF-1.4\n% ORCA synthetic bank transfer evidence - local cash-cycle run ${runId}, statement ${statementId}. Not a real bank document.\n%%EOF\n`,
    'utf8',
  );
}

function csvRows(csv) {
  const [header, ...lines] = csv.split(/\r?\n/).filter(Boolean);
  const columns = header.split(',');
  return {
    header,
    rows: lines.map((line) => {
      const cells = line.split(',');
      return {
        line,
        ...Object.fromEntries(columns.map((name, i) => [name, cells[i]])),
      };
    }),
  };
}

async function done(state, step, run) {
  if (state.steps[step]) {
    log(step, 'already done in this run; skipped.');
    return state.steps[step];
  }
  log(step, 'running...');
  const result = await run();
  state.steps[step] = { ...result, at: new Date().toISOString() };
  saveState(state);
  return state.steps[step];
}

// Normal outbound flow through the public API: seller order -> allocation -> wave -> pick ->
// pack -> automatic Mock3PL booking. Leaves one COD waybill waiting for handover.
async function prepareCodParcel(api, mock, config, args, picker, state) {
  const seller = await api.login(config.sellerEmail);
  const manager = await api.login(config.managerEmail);
  const wh = { warehouseId: state.warehouseId };
  const [provinceCode, wardCode] = args.ward.split(':');
  const orderCode = `CC-${state.runId}`;
  const accepted = await api.data(seller, 'POST', '/v1/orders', {
    headers: { 'x-idempotency-key': randomUUID() },
    json: {
      externalOrderCode: orderCode,
      sourceChannel: 'cash-cycle-script',
      recipientName: 'Nguoi nhan thu nghiem',
      recipientPhone: '0912345678',
      recipientAddress: `Synthetic address for cash-cycle run ${state.runId}`,
      toProvinceCode: provinceCode,
      toWardCode: wardCode,
      codAmount: config.codVnd,
      declaredValue: config.codVnd,
      customerShippingFee: '0',
      shippingFeePayer: 'SENDER',
      deliveryTier: 'BALANCED',
      items: [{ productId: args.product, qty: 1, unitPrice: config.codVnd }],
    },
  });
  const order = await poll(
    'Order allocation',
    () => api.data(seller, 'GET', `/v1/orders/${accepted.orderId}`),
    (o) => !['RECEIVED', 'VALIDATED'].includes(o.status),
  );
  if (order.status !== 'ALLOCATED')
    fail('CASH_CYCLE.NOT_ALLOCATED', `Order ended at ${order.status}.`, {
      holdReason: order.holdReason,
    });
  log('0-cod-parcel', `order ${orderCode} ALLOCATED, COD ${config.codVnd} VND`);

  // A wave only takes work allocated before its committed cut-off, which must be in the past.
  await delay(2000);
  const request = await api.data(manager, 'POST', '/v1/warehouse-ops/waves', {
    query: wh,
    json: {
      clientScanId: randomUUID(),
      cutoffAt: new Date(Date.now() - 1000).toISOString(),
      assigneeId: picker.userId,
      maxParcels: 50,
    },
  });
  const wave = await poll(
    'Pick wave creation',
    () =>
      api.data(
        manager,
        'GET',
        `/v1/warehouse-ops/wave-requests/${request.requestId}`,
        { query: wh },
      ),
    (r) => r.status !== 'PROCESSING',
  );
  if (wave.status !== 'COMPLETED')
    fail('CASH_CYCLE.WAVE_FAILED', 'Pick wave was not created.', {
      errorCode: wave.errorCode,
    });
  const detail = await api.data(
    picker.token,
    'GET',
    `/v1/warehouse-ops/waves/${wave.waveId}`,
    { query: wh },
  );
  let fulfillmentOrderId;
  for (const line of detail.lines.filter((l) => l.orderCode === orderCode)) {
    const picked = await api.data(
      picker.token,
      'POST',
      `/v1/warehouse-ops/pick-lines/${line.id}/confirm`,
      {
        query: wh,
        json: {
          clientScanId: randomUUID(),
          expectedVersion: line.version,
          binScan: line.binCode,
          skuScan: line.sku,
          lotScan: line.lotCode,
          qty: line.remainingQty,
        },
      },
    );
    fulfillmentOrderId = picked.fulfillmentOrderId;
  }
  if (!fulfillmentOrderId)
    fail('CASH_CYCLE.NOT_PICKED', 'The wave holds no line of this order.');
  const parcelRoute = `/v1/warehouse/fulfillment/parcels/${fulfillmentOrderId}`;
  const parcel = await api.data(picker.token, 'GET', parcelRoute, {
    query: wh,
  });
  await api.data(picker.token, 'POST', `${parcelRoute}/pack`, {
    query: wh,
    json: {
      operationId: randomUUID(),
      expectedVersion: parcel.version,
      actualWeightG: 500,
      actualLengthCm: '20',
      actualWidthCm: '15',
      actualHeightCm: '10',
      contents: parcel.items.map((i) => ({ itemId: i.id, qty: i.qty })),
      materials: [],
    },
  });
  const booked = await poll(
    'Mock3PL booking',
    () => api.data(picker.token, 'GET', parcelRoute, { query: wh }),
    (p) =>
      p.shipments.some(
        (s) => s.bookingState === 'CONFIRMED' && s.trackingNumber,
      ),
  );
  const shipment = booked.shipments.find((s) => s.bookingState === 'CONFIRMED');
  if (!(await mock.knows(shipment.trackingNumber)))
    fail(
      'CASH_CYCLE.NOT_MOCK3PL',
      'The waybill was not booked with Mock3PL; set DISPATCH_CARRIER_TRANSPORT=MOCK3PL.',
    );
  const simulated = await mock.json(
    'GET',
    `/v1/tracking/${shipment.trackingNumber}`,
  );
  if (simulated.status !== 'LABEL_CREATED')
    fail(
      'CASH_CYCLE.MOVED_BEFORE_HANDOVER',
      `Mock3PL moved the parcel to ${simulated.status} before handover; run mock3pl with MOCK_AUTO_TRACKING=false.`,
    );
  log(
    '0-cod-parcel',
    `packed and booked with Mock3PL: ${shipment.trackingNumber}`,
  );
  return {
    orderId: accepted.orderId,
    orderCode,
    fulfillmentOrderId,
    shipmentId: shipment.id,
    trackingNumber: shipment.trackingNumber,
  };
}

async function settle(config, args) {
  const api = client(config);
  const scenarioId = requiredEnv('DISPATCH_MOCK3PL_SCENARIO');
  const mock = mockClient(
    config,
    requiredEnv('MOCK_CONTROL_TOKEN'),
    scenarioId,
  );
  const state = args.run
    ? readState(args.run)
    : {
        runId: randomBytes(6).toString('hex'),
        warehouseId: args.warehouse,
        scenarioId,
        args: {
          shipment: args.shipment,
          product: args.product,
          ward: args.ward,
        },
        steps: {},
      };
  if (state.scenarioId !== scenarioId)
    fail(
      'CASH_CYCLE.SCENARIO_CHANGED',
      'Resume with the same Mock3PL scenario.',
    );
  Object.assign(args, state.args);
  saveState(state);
  console.log(`Run ${state.runId}; state file ${statePath(state.runId)}`);
  const picker = await api.session(config.warehouseEmail);
  const warehouse = picker.token;
  const accountant = await api.login(config.accountantEmail);
  // Warehouse Staff has no shipment.read grant; the dispatcher reads shipment status.
  const ops = await api.login(config.opsEmail);
  const wh = { warehouseId: state.warehouseId };

  if (args.product || state.steps['0-cod-parcel']) {
    const parcel = await done(state, '0-cod-parcel', () =>
      prepareCodParcel(api, mock, config, args, picker, state),
    );
    args.shipment = parcel.shipmentId;
  }

  const handover = await done(state, '1-handover', async () => {
    const options = await api.data(
      warehouse,
      'GET',
      '/v1/warehouse/fulfillment/handover',
      { query: wh },
    );
    // Only hand over a waybill the simulator booked; real sandbox waybills share this queue.
    let candidate;
    for (const s of options.shipments) {
      if (args.shipment && s.id !== args.shipment) continue;
      if (s.trackingNumber && (await mock.knows(s.trackingNumber))) {
        candidate = s;
        break;
      }
    }
    if (!candidate)
      fail(
        'CASH_CYCLE.NO_HANDOVER_CANDIDATE',
        'No Mock3PL waybill is waiting for handover in this warehouse. Pack a COD order booked with Mock3PL first.',
        { candidates: options.shipments.map((s) => s.id) },
      );
    const shipment = await api.data(
      ops,
      'GET',
      `/v1/shipments/${candidate.id}`,
    );
    const manifest = await api.data(
      warehouse,
      'POST',
      '/v1/warehouse/fulfillment/manifests',
      {
        query: wh,
        json: { operationId: randomUUID(), shipmentIds: [candidate.id] },
      },
    );
    const base = `/v1/warehouse/fulfillment/manifests/${manifest.id}`;
    const presigned = await api.data(
      warehouse,
      'POST',
      `${base}/evidence/presign`,
      {
        query: wh,
        json: {
          contentType: 'image/png',
          fileSizeBytes: HANDOVER_PHOTO.length,
          sha256: sha256(HANDOVER_PHOTO),
        },
      },
    );
    const put = await fetch(presigned.upload.uploadUrl, {
      method: presigned.upload.method ?? 'PUT',
      headers: presigned.upload.headers,
      body: HANDOVER_PHOTO,
      signal: AbortSignal.timeout(30_000),
    });
    if (!put.ok)
      fail(
        'CASH_CYCLE.EVIDENCE_UPLOAD_FAILED',
        'Handover photo upload failed.',
        {
          status: put.status,
        },
      );
    await api.data(warehouse, 'POST', `${base}/evidence/confirm`, {
      query: wh,
      json: { evidenceKey: presigned.evidenceKey },
    });
    const signed = await api.data(warehouse, 'POST', `${base}/sign`, {
      query: wh,
      json: {
        operationId: randomUUID(),
        confirmedParcelCount: 1,
        carrierSignerName: `Synthetic Mock3PL courier ${state.runId}`,
        evidenceKey: presigned.evidenceKey,
      },
    });
    log(
      '1-handover',
      `manifest ${manifest.id} ${signed.status}, waybill ${candidate.trackingNumber}`,
    );
    return {
      shipmentId: candidate.id,
      trackingNumber: candidate.trackingNumber,
      tenantId: shipment.tenantId,
      carrierCode: shipment.carrierCode,
      manifestId: manifest.id,
      manifestStatus: signed.status,
    };
  });

  await done(state, '2-mock3pl-delivered', async () => {
    await mock.json(
      'POST',
      `/v1/shipments/${handover.trackingNumber}/fast-forward`,
      {
        requestRef: `cc-${state.runId}`,
        maxSteps: 12,
      },
    );
    const tracking = await poll(
      'Mock3PL delivery',
      () => mock.json('GET', `/v1/tracking/${handover.trackingNumber}`),
      (t) => ['DELIVERED', 'RETURNED', 'CANCELLED'].includes(t.status),
    );
    if (tracking.status !== 'DELIVERED')
      fail(
        'CASH_CYCLE.NOT_DELIVERED',
        `Mock3PL ended at ${tracking.status}; use a HAPPY scenario profile for this carrier.`,
      );
    log('2-mock3pl-delivered', `simulator status ${tracking.status}`);
    return { simulatorStatus: tracking.status };
  });

  await done(state, '3-webhook-received', async () => {
    const shipment = await poll(
      'ORCA webhook ingest',
      () => api.data(ops, 'GET', `/v1/shipments/${handover.shipmentId}`),
      (s) => s.status === 'DELIVERED',
    );
    const timeline = await api.page(
      ops,
      'GET',
      `/v1/shipments/${handover.shipmentId}/timeline`,
    );
    if (!timeline.length)
      fail(
        'CASH_CYCLE.NO_TIMELINE',
        'Shipment is DELIVERED but has no carrier events.',
      );
    log(
      '3-webhook-received',
      `ORCA shipment ${shipment.status}, ${timeline.length} carrier events`,
    );
    return { orcaStatus: shipment.status, eventCount: timeline.length };
  });

  const imported = await done(state, '4-csv-imported', async () => {
    const carrier = handover.carrierCode;
    if (!['GHN', 'GHTK', 'VIETTEL_POST'].includes(carrier))
      fail(
        'CASH_CYCLE.UNSUPPORTED_CARRIER',
        `Carrier ${carrier} has no settlement import.`,
      );
    const csv = await mock.text(`/v1/carriers/${carrier}/settlement`, {
      batchId: `cc-${state.runId}`,
    });
    // The simulator exports every settled parcel in the scenario; keep only this run's
    // waybill so earlier demo rows do not change the bank amount this run must prove.
    const { header, rows } = csvRows(csv);
    const row = rows.find((r) => r.waybill === handover.trackingNumber);
    if (!row || row.status !== 'DELIVERED')
      fail(
        'CASH_CYCLE.CSV_ROW_MISSING',
        'Settlement CSV has no DELIVERED row for the waybill.',
      );
    if (!(BigInt(row.cod_collected_vnd) > 0n) || !(BigInt(row.net_vnd) > 0n))
      fail(
        'CASH_CYCLE.NOT_COD',
        'The parcel must be COD with collected COD above carrier fees.',
        { codVnd: row.cod_collected_vnd, netVnd: row.net_vnd },
      );
    const form = new FormData();
    form.set('carrierCode', carrier);
    form.set(
      'file',
      new Blob([`${header}\r\n${row.line}\r\n`], { type: 'text/csv' }),
      `mock3pl-${carrier}-${state.runId}.csv`,
    );
    const upload = await api.data(
      accountant,
      'POST',
      '/v1/reconciliation/settlement-batches',
      {
        form,
      },
    );
    const batch = await poll(
      'Settlement batch processing',
      async () =>
        (
          await api.page(
            accountant,
            'GET',
            '/v1/reconciliation/settlement-batches',
            {
              query: { limit: 50 },
            },
          )
        ).find((b) => b.id === upload.batchId),
      (b) => b && b.totalRows > 0 && b.processedRows === b.totalRows,
    );
    const records = await api.page(
      accountant,
      'GET',
      `/v1/reconciliation/settlement-batches/${upload.batchId}/records`,
    );
    const record = records.find(
      (r) => r.trackingNumber === handover.trackingNumber,
    );
    if (record?.matchStatus !== 'AUTO_MATCHED' || record.discrepancies?.length)
      fail(
        'CASH_CYCLE.ROW_NOT_MATCHED',
        'The waybill row did not auto-match cleanly.',
        {
          matchStatus: record?.matchStatus,
          discrepancies: record?.discrepancies,
        },
      );
    log(
      '4-csv-imported',
      `batch ${upload.batchId} ${batch.status}, row ${record.matchStatus}`,
    );
    return {
      batchId: upload.batchId,
      codVnd: row.cod_collected_vnd,
      netVnd: row.net_vnd,
      matchStatus: record.matchStatus,
    };
  });

  const batchRoute = `/v1/reconciliation/settlement-batches/${imported.batchId}`;
  await done(state, '5-remittance-verified', async () => {
    // BR-39: the CSV alone must not credit COD.
    try {
      await api.data(accountant, 'POST', `${batchRoute}/complete`);
      fail(
        'CASH_CYCLE.UNFUNDED_LOCK_ACCEPTED',
        'Batch locked without bank evidence.',
      );
    } catch (error) {
      if (
        error instanceof CashCycleError &&
        error.code === 'CASH_CYCLE.UNFUNDED_LOCK_ACCEPTED'
      )
        throw error;
      if (
        !(error instanceof CashCycleError) ||
        !String(error.code).includes('REMITTANCE_NOT_VERIFIED')
      )
        throw error;
    }
    const remittance = await api.data(
      accountant,
      'POST',
      `${batchRoute}/remittances`,
      {
        json: {
          bankReference: `SYN-CC-${state.runId}`,
          amountVnd: imported.netVnd,
          receivedAt: new Date().toISOString(),
          evidenceRef: `synthetic local Mock3PL remittance for cash-cycle run ${state.runId}`,
        },
      },
    );
    log(
      '5-remittance-verified',
      `unfunded lock refused; remittance ${remittance.id} ${imported.netVnd} VND`,
    );
    return { remittanceId: remittance.id, amountVnd: imported.netVnd };
  });

  await done(state, '6-batch-locked', async () => {
    const lockedFrom = new Date();
    const result = await api.data(accountant, 'POST', `${batchRoute}/complete`);
    if (result.postedCount !== 1 || result.creditedVnd !== imported.codVnd)
      fail(
        'CASH_CYCLE.CREDIT_MISMATCH',
        'Batch lock did not credit exactly this COD.',
        result,
      );
    const ledger = await api.page(accountant, 'GET', '/v1/billing/ledger', {
      query: { tenantId: handover.tenantId, limit: 100 },
    });
    const credit = ledger.find(
      (e) =>
        e.entryType === 'COD_CREDIT' &&
        e.sourceType === 'RECONCILIATION_POSTING' &&
        e.amountVnd === imported.codVnd &&
        new Date(e.postedAt) >= new Date(lockedFrom.getTime() - 5000),
    );
    if (!credit)
      fail(
        'CASH_CYCLE.LEDGER_CREDIT_MISSING',
        'No COD_CREDIT ledger entry for the lock.',
      );
    try {
      await api.data(accountant, 'POST', `${batchRoute}/complete`);
      fail(
        'CASH_CYCLE.DOUBLE_LOCK_ACCEPTED',
        'A completed batch was locked twice.',
      );
    } catch (error) {
      if (
        !(error instanceof CashCycleError) ||
        error.code === 'CASH_CYCLE.DOUBLE_LOCK_ACCEPTED'
      )
        throw error;
    }
    log(
      '6-batch-locked',
      `COD_CREDIT ${credit.amountVnd} VND, ledger entry ${credit.id}`,
    );
    return {
      ledgerEntryId: credit.id,
      creditedVnd: credit.amountVnd,
      postedAt: credit.postedAt,
    };
  });

  const due = nextStatementRun(
    new Date(state.steps['6-batch-locked'].postedAt),
  );
  state.statementDueAt = due.toISOString();
  saveState(state);
  console.log(
    `\nPASS steps 1-6. Keep the worker running; it builds the statement at ${businessTime(due)}.\n` +
      `Then run: node scripts/run-mock3pl-cash-cycle.mjs --phase=statement --run=${state.runId}`,
  );
}

async function findStatement(api, token, state) {
  const credit = state.steps['6-batch-locked'];
  const statements = await api.page(token, 'GET', '/v1/billing/statements', {
    query: { tenantId: state.steps['1-handover'].tenantId, limit: 100 },
  });
  for (const statement of statements) {
    if (
      !statement.cutoffAt ||
      new Date(statement.cutoffAt) <= new Date(credit.postedAt)
    )
      continue;
    const lines = await api.page(
      token,
      'GET',
      `/v1/billing/statements/${statement.id}/lines`,
      {
        query: { tenantId: state.steps['1-handover'].tenantId, limit: 100 },
      },
    );
    const line = lines.find((l) => l.ledgerEntryId === credit.ledgerEntryId);
    if (line) return { statement, line };
  }
  return undefined;
}

async function statementPhase(config, args) {
  const state = readState(args.run);
  if (!state.steps['6-batch-locked'])
    fail('CASH_CYCLE.PHASE_ORDER', 'Finish --phase=settle first.');
  if (Date.now() < new Date(state.statementDueAt).getTime())
    fail(
      'CASH_CYCLE.TOO_EARLY',
      `The weekly statement is generated at ${businessTime(new Date(state.statementDueAt))}.`,
    );
  const api = client(config);
  const accountant = await api.login(config.accountantEmail);
  const tenantId = state.steps['1-handover'].tenantId;
  await done(state, '7-weekly-statement', async () => {
    const found = await findStatement(api, accountant, state);
    if (!found)
      fail(
        'CASH_CYCLE.STATEMENT_MISSING',
        'No statement carries the COD credit yet. Check that the worker ran payout-monday.',
      );
    let { statement } = found;
    if (statement.status === 'DRAFT') {
      // Manual send path; generation is expected to send automatically.
      await api.data(
        accountant,
        'POST',
        `/v1/billing/statements/${statement.id}/send`,
        {
          query: { tenantId },
          json: { operationKey: randomUUID(), version: statement.version },
        },
      );
      log('7-weekly-statement', 'statement was DRAFT; sent by Accountant.');
    }
    statement = await api.data(
      accountant,
      'GET',
      `/v1/billing/statements/${statement.id}`,
      {
        query: { tenantId },
      },
    );
    let confirmedBy = 'AUTO_CONFIRM_DEADLINE';
    if (config.ownerEmail && statement.status === 'SENT') {
      const owner = await api.login(config.ownerEmail);
      const confirmed = await api.data(
        owner,
        'POST',
        `/v1/billing/statements/${statement.id}/confirm`,
        {
          json: { operationKey: randomUUID(), version: statement.version },
        },
      );
      confirmedBy = 'SELLER_OWNER';
      statement = { ...statement, status: confirmed.status };
    }
    log(
      '7-weekly-statement',
      `statement ${statement.id} ${statement.status}, line ${found.line.amountVnd} VND (${found.line.lineStatus})`,
    );
    return {
      statementId: statement.id,
      status: statement.status,
      lineId: found.line.id,
      lineAmountVnd: found.line.amountVnd,
      reviewDeadlineAt: statement.reviewDeadlineAt,
      confirmedBy,
    };
  });
  const deadline = new Date(state.steps['7-weekly-statement'].reviewDeadlineAt);
  console.log(
    `\nPASS step 7. Approval and transfer open at ${businessTime(deadline)}.\n` +
      `Then run: node scripts/run-mock3pl-cash-cycle.mjs --phase=payout --run=${state.runId}`,
  );
}

// Accountant approval, private transfer evidence, recorded transfer and the PAYOUT debit.
async function recordPayout(api, accountant, tenantId, statementId, state) {
  const route = `/v1/billing/statements/${statementId}`;
  await done(state, '8-payout-recorded', async () => {
    let statement = await api.data(accountant, 'GET', route, {
      query: { tenantId },
    });
    if (statement.status !== 'APPROVED') {
      if (!['CONFIRMED', 'AUTO_CONFIRMED'].includes(statement.status))
        fail(
          'CASH_CYCLE.NOT_CONFIRMED',
          `Statement is ${statement.status}; it must be confirmed.`,
        );
      await api.data(accountant, 'POST', `${route}/approve`, {
        query: { tenantId },
        json: { operationKey: randomUUID(), version: statement.version },
      });
      statement = await api.data(accountant, 'GET', route, {
        query: { tenantId },
      });
    }
    const amountVnd = statement.approvedAmountVnd;
    // The statement nets the COD credit against the seller's fees, so it may be below the COD.
    if (!amountVnd || !(BigInt(amountVnd) > 0n))
      fail(
        'CASH_CYCLE.APPROVED_AMOUNT',
        'The statement has no positive approved amount to transfer.',
        {
          approvedAmountVnd: amountVnd,
        },
      );
    const form = new FormData();
    form.set(
      'file',
      new Blob([syntheticPdf(state.runId, statementId)], {
        type: 'application/pdf',
      }),
      `transfer-${state.runId}.pdf`,
    );
    const evidence = await api.data(
      accountant,
      'POST',
      `${route}/transfer-evidence`,
      {
        query: { tenantId },
        form,
      },
    );
    const paid = await api.data(accountant, 'POST', `${route}/transfers`, {
      query: { tenantId },
      json: {
        operationKey: randomUUID(),
        version: statement.version,
        amountVnd,
        bankReference: `SYN-PAYOUT-${state.runId}`,
        evidenceKey: evidence.evidenceKey,
        transferredAt: new Date().toISOString(),
      },
    });
    const detail = await api.data(accountant, 'GET', route, {
      query: { tenantId },
    });
    if (detail.status !== 'PAID' || detail.transfer?.amountVnd !== amountVnd)
      fail(
        'CASH_CYCLE.NOT_PAID',
        'Statement is not PAID with the recorded transfer.',
        {
          status: detail.status,
        },
      );
    const ledger = await api.page(accountant, 'GET', '/v1/billing/ledger', {
      query: { tenantId, limit: 100 },
    });
    const debit = ledger.find(
      (e) => e.entryType === 'PAYOUT' && e.amountVnd === `-${amountVnd}`,
    );
    if (!debit)
      fail('CASH_CYCLE.PAYOUT_DEBIT_MISSING', 'No PAYOUT ledger debit found.');
    log(
      '8-payout-recorded',
      `statement PAID, transfer ${paid.transferId ?? detail.transfer.id} ${amountVnd} VND`,
    );
    return {
      status: detail.status,
      transferId: detail.transfer.id,
      amountVnd,
      isLate: detail.transfer.isLate,
      payoutLedgerEntryId: debit.id,
    };
  });
}

async function payoutPhase(config, args) {
  const state = readState(args.run);
  const review = state.steps['7-weekly-statement'];
  if (!review)
    fail('CASH_CYCLE.PHASE_ORDER', 'Finish --phase=statement first.');
  if (Date.now() < new Date(review.reviewDeadlineAt).getTime())
    fail(
      'CASH_CYCLE.TOO_EARLY',
      `Approval opens at ${businessTime(new Date(review.reviewDeadlineAt))}.`,
    );
  const api = client(config);
  const accountant = await api.login(config.accountantEmail);
  const tenantId = state.steps['1-handover'].tenantId;
  await recordPayout(api, accountant, tenantId, review.statementId, state);
  console.log(
    `\nPASS steps 1-8 for run ${state.runId}: the Mock3PL cash cycle completed.`,
  );
}

// On-demand statement (docs/ON-DEMAND-PAYOUT.md): settle this run's period right after step 6
// instead of waiting for the Monday statement and the Wednesday transfer window.
async function instantPhase(config, args) {
  const state = readState(args.run);
  const credit = state.steps['6-batch-locked'];
  if (!credit) fail('CASH_CYCLE.PHASE_ORDER', 'Finish --phase=settle first.');
  if (state.steps['7-weekly-statement'])
    fail(
      'CASH_CYCLE.PHASE_ORDER',
      'This run is already on a weekly statement.',
    );
  const api = client(config);
  const accountant = await api.login(config.accountantEmail);
  const tenantId = state.steps['1-handover'].tenantId;
  const review = await done(state, '7-on-demand-statement', async () => {
    // Freight is billed while booking, before step 0 is recorded: keep an hour of margin.
    const firstAt = Math.min(
      ...Object.values(state.steps).map((step) => new Date(step.at).getTime()),
    );
    const created = await api.data(
      accountant,
      'POST',
      '/v1/billing/statements/on-demand',
      {
        query: { tenantId },
        json: {
          operationKey: randomUUID(),
          periodFrom: new Date(firstAt - 3_600_000).toISOString(),
          periodTo: new Date().toISOString(),
        },
      },
    );
    const lines = await api.page(
      accountant,
      'GET',
      `/v1/billing/statements/${created.statementId}/lines`,
      { query: { tenantId, limit: 100 } },
    );
    const line = lines.find((l) => l.ledgerEntryId === credit.ledgerEntryId);
    if (!line)
      fail(
        'CASH_CYCLE.STATEMENT_MISSING',
        'The on-demand statement does not carry the COD credit.',
      );
    const seller = await api.login(config.sellerEmail);
    const confirmed = await api.data(
      seller,
      'POST',
      `/v1/billing/statements/${created.statementId}/confirm`,
      { json: { operationKey: randomUUID(), version: created.version } },
    );
    log(
      '7-on-demand-statement',
      `statement ${created.statementId} sent, ${confirmed.status} by the Seller; ${lines.length} lines, COD line ${line.amountVnd} VND`,
    );
    return {
      statementId: created.statementId,
      status: confirmed.status,
      lineId: line.id,
      lineAmountVnd: line.amountVnd,
      lineCount: lines.length,
    };
  });
  await recordPayout(api, accountant, tenantId, review.statementId, state);
  console.log(
    `\nPASS steps 0-8 for run ${state.runId}: the Mock3PL cash cycle completed with an on-demand statement.`,
  );
}

try {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  if (args.phase === 'settle') await settle(config, args);
  else if (args.phase === 'statement') await statementPhase(config, args);
  else if (args.phase === 'instant') await instantPhase(config, args);
  else await payoutPhase(config, args);
} catch (error) {
  // Never print tokens, passwords or full responses; codes and safe details only.
  if (error instanceof CashCycleError) {
    console.error(`FAIL ${error.code}: ${error.message}`);
    if (error.details) console.error(JSON.stringify(error.details));
  } else {
    // fetch() hides the network reason (refused, reset, DNS) in cause.code.
    const cause =
      error instanceof Error && error.cause && typeof error.cause === 'object'
        ? ` (${error.cause.code ?? error.cause.message ?? 'unknown cause'})`
        : '';
    console.error(
      `FAIL CASH_CYCLE.UNEXPECTED: ${error instanceof Error ? error.message : error}${cause}`,
    );
  }
  process.exitCode = 1;
}
