import { writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import {
  validateSellerNotification,
  matchSellerNotification,
  sellerNotificationMessage,
} from './seller-notification-mapping.mjs';

const origin = 'https://api.orcaaxis.tech';
const base = `${origin}/api/v1/seller-notifications`;
const credentials = {
  httpHeaderAuth: {
    id: 'orca-seller-owner-jwt',
    name: 'ORCA Seller Owner JWT',
  },
};
const node = (id, name, type, version, x, y, parameters, extra = {}) => ({
  id,
  name,
  type: `n8n-nodes-base.${type}`,
  typeVersion: version,
  position: [x, y],
  parameters,
  ...extra,
});
const target = (name) => ({ node: name, type: 'main', index: 0 });
const main = (...names) => ({ main: names.map((name) => [target(name)]) });
const code = (id, name, x, y, jsCode) =>
  node(id, name, 'code', 2, x, y, { mode: 'runOnceForAllItems', jsCode });
const http = (id, name, x, y, url, method = 'GET', jsonBody, options = {}) =>
  node(
    id,
    name,
    'httpRequest',
    4.2,
    x,
    y,
    {
      method,
      url,
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      ...(jsonBody ? { sendBody: true, specifyBody: 'json', jsonBody } : {}),
      options: {
        timeout: 10000,
        redirect: { redirect: { followRedirects: false } },
        ...options,
        response: {
          response: { neverError: true, ...options.response?.response },
        },
      },
    },
    {
      credentials,
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 500,
      onError: 'continueRegularOutput',
    },
  );

const condition = (id, name, x, y, expression) =>
  node(id, name, 'if', 2.2, x, y, {
    conditions: {
      options: { caseSensitive: true, typeValidation: 'strict', version: 2 },
      conditions: [
        {
          id: `${id}-test`,
          leftValue: expression,
          rightValue: true,
          operator: { type: 'boolean', operation: 'true', singleValue: true },
        },
      ],
      combinator: 'and',
    },
    options: {},
  });
for (const [number, family, label] of [
  ['11', 'BILLING', 'invoices and payout review'],
  ['13', 'ORDERS', 'held and backordered orders'],
]) {
  const wf = {
    id: `orcaWf${number}SellerNoticesV1`,
    name: `ORCA WF-${number} — ${label}`,
    active: false,
    nodes: [
      node(
        'webhook',
        'Signed seller notice',
        'webhook',
        2,
        0,
        0,
        {
          httpMethod: 'POST',
          path: `orca/wf${number}-seller-notices`,
          responseMode: 'responseNode',
          options: { rawBody: true },
        },
        { webhookId: `orca-wf${number}-seller-notices` },
      ),
      code(
        'raw',
        'Capture exact raw bytes',
        180,
        0,
        "const items=$input.all();for(let i=0;i<items.length;i++){const b=await this.helpers.getBinaryDataBuffer(i,'data');const raw=b.toString('utf8');if(b.length>65536||!Buffer.from(raw,'utf8').equals(b))throw new Error('SS1035.INVALID_RAW_EVENT');items[i].json.rawBody=raw;}return items;",
      ),
      node(
        'hmac',
        'HMAC exact bytes',
        'crypto',
        2,
        360,
        0,
        {
          action: 'hmac',
          type: 'SHA256',
          binaryData: true,
          binaryPropertyName: 'data',
          dataPropertyName: 'computedHmac',
          encoding: 'hex',
        },
        {
          credentials: {
            crypto: {
              id: `orca-wf${number}-seller-notification-hmac`,
              name: `ORCA WF-${number} Webhook HMAC`,
            },
          },
        },
      ),
      code(
        'verify',
        'Verify signed notice',
        540,
        0,
        `${validateSellerNotification.toString()}\nconst {timingSafeEqual}=require('crypto');return $input.all().map((item,index)=>{try{return {json:{valid:true,...validateSellerNotification(item.json.headers,item.json.rawBody,item.json.computedHmac,timingSafeEqual)},pairedItem:{item:index}};}catch{return {json:{valid:false},pairedItem:{item:index}};}});`,
      ),
      condition(
        'valid',
        'Valid signed notice?',
        720,
        0,
        '={{ $json.valid === true }}',
      ),
      node(
        'reject',
        'Reject invalid notice',
        'respondToWebhook',
        1.4,
        920,
        180,
        {
          respondWith: 'json',
          responseBody: '{"code":"SS1035.INVALID_SIGNED_EVENT"}',
          options: { responseCode: 401 },
        },
      ),
      http(
        'read',
        'Read authoritative notice',
        920,
        0,
        `=${base}/{{ $json.id }}`,
      ),
      code(
        'match',
        'Match seller scope and source',
        1120,
        0,
        `${matchSellerNotification.toString()}\nreturn $input.all().map((item,index)=>({json:matchSellerNotification(item.json,$('Verify signed notice').all()[index].json),pairedItem:{item:index}}));`,
      ),
      node(
        'ack',
        'Acknowledge durable notice',
        'respondToWebhook',
        1.4,
        1320,
        0,
        {
          respondWith: 'json',
          responseBody: '{"accepted":true}',
          options: { responseCode: 200 },
        },
      ),
      node(
        'poll',
        'Recover seller notifications',
        'scheduleTrigger',
        1.2,
        300,
        420,
        { rule: { interval: [{ field: 'minutes', minutesInterval: 1 }] } },
      ),
      http(
        'refresh',
        'Capture current seller intents',
        500,
        420,
        `${base}/refresh`,
        'POST',
        JSON.stringify({ family }),
      ),
      code(
        'check-refresh',
        'Check capture response',
        600,
        420,
        "const r=$input.first().json;if(r.success!==true||!Number.isSafeInteger(r.data?.captured)||typeof r.data?.hasMore!=='boolean')throw new Error('SS1035.CAPTURE_UNAVAILABLE');return $input.all();",
      ),
      http(
        'pending',
        'Read pending seller notices',
        700,
        420,
        `${base}?family=${family}`,
      ),
      code(
        'expand',
        'Expand pending notices',
        900,
        420,
        "const r=$input.first().json;if(r.success!==true||!Array.isArray(r.data?.items))throw new Error('SS1035.INVALID_PENDING_RESPONSE');return r.data.items.map(n=>({json:n}));",
      ),
      condition(
        'pending-family',
        'Pending in this workflow?',
        1540,
        0,
        `={{ $json.status === 'PENDING' && $json.family === '${family}' }}`,
      ),
      ...(family === 'BILLING'
        ? [
            code(
              'path',
              'Allowlist scoped PDF path',
              1740,
              0,
              "return $input.all().map((item,index)=>{if(!/^\\/api\\/v1\\/billing\\/(invoices|statements)\\/[0-9a-f-]{36}\\/pdf$/.test(item.json.pdfPath)||!item.json.pdfPath.includes(item.json.payload.resourceId))throw new Error('SS1035.INVALID_PDF_PATH');return {...item,pairedItem:{item:index}};});",
            ),
            http(
              'pdf',
              'Read scoped PDF',
              1940,
              0,
              `=${origin}{{ $json.pdfPath }}`,
              'GET',
              undefined,
              {
                response: {
                  response: {
                    responseFormat: 'file',
                    outputPropertyName: 'document',
                  },
                },
              },
            ),
            code(
              'pdf-check',
              'Bound PDF before claiming',
              2140,
              0,
              "const items=$input.all(),output=[];for(let i=0;i<items.length;i++){try{const bytes=await this.helpers.getBinaryDataBuffer(i,'document');if(bytes.length>4194304||bytes.subarray(0,5).toString()!=='%PDF-')throw new Error('SS1035.INVALID_PDF');output.push({...items[i],json:$('Allowlist scoped PDF path').all()[i].json,pairedItem:{item:i}});}catch{console.warn(JSON.stringify({code:'SS1035.PDF_UNAVAILABLE'}));}}return output;",
            ),
          ]
        : []),
      node('claim-ref', 'Generate delivery claim', 'crypto', 2, 2340, 0, {
        action: 'generate',
        encodingType: 'uuid',
        dataPropertyName: 'claimRef',
      }),
      http(
        'claim',
        'Claim seller delivery',
        2540,
        0,
        `=${base}/{{ $json.id }}/claim`,
        'POST',
        '={{ JSON.stringify({claimRef:$json.claimRef}) }}',
      ),
      code(
        'check-claim',
        'Check claim response',
        2640,
        0,
        "return $input.all().flatMap((item,index)=>{const r=item.json;if(r.success===true&&typeof r.data?.shouldSend==='boolean')return [{...item,pairedItem:{item:index}}];console.warn(JSON.stringify({code:'SS1035.CLAIM_UNAVAILABLE'}));return [];});",
      ),
      condition(
        'first',
        'First confirmed delivery claim?',
        2740,
        0,
        '={{ $json.success === true && $json.data?.shouldSend === true }}',
      ),
      code(
        'message',
        'Prepare scoped message',
        2940,
        0,
        `${sellerNotificationMessage.toString()}\nreturn $input.all().map((item,index)=>({json:sellerNotificationMessage(item.json,'${family}'),${family === 'BILLING' ? "binary:$('Bound PDF before claiming').itemMatching(index).binary," : ''}pairedItem:{item:index}}));`,
      ),
      node(
        'send',
        'Send seller email',
        'emailSend',
        2.1,
        3140,
        0,
        {
          fromEmail: 'notifications@example.invalid',
          toEmail: '={{ $json.recipient }}',
          subject: '={{ $json.subject }}',
          emailFormat: 'text',
          text: '={{ $json.text }}',
          options: family === 'BILLING' ? { attachments: 'document' } : {},
        },
        {
          credentials: {
            smtp: { id: 'orca-smtp-placeholder', name: 'ORCA SMTP' },
          },
          onError: 'continueErrorOutput',
          retryOnFail: false,
        },
      ),
      http(
        'delivered',
        'Record provider acknowledgement',
        3340,
        -80,
        `=${base}/{{ $('Claim seller delivery').item.json.data.id }}/outcome`,
        'POST',
        "={{ JSON.stringify({claimRef:$('Claim seller delivery').item.json.data.claimRef,status:'DELIVERED'}) }}",
      ),
      http(
        'unknown',
        'Record uncertain provider outcome',
        3340,
        140,
        `=${base}/{{ $('Claim seller delivery').item.json.data.id }}/outcome`,
        'POST',
        "={{ JSON.stringify({claimRef:$('Claim seller delivery').item.json.data.claimRef,status:'UNKNOWN'}) }}",
      ),
      code(
        'check-outcome',
        'Check outcome persistence',
        3540,
        0,
        "for(const item of $input.all()){const r=item.json;if(r.success!==true||!['DELIVERED','UNKNOWN'].includes(r.data?.status))throw new Error('SS1035.OUTCOME_UNAVAILABLE');}return $input.all();",
      ),
    ],
    connections: {
      'Signed seller notice': main('Capture exact raw bytes'),
      'Capture exact raw bytes': main('HMAC exact bytes'),
      'HMAC exact bytes': main('Verify signed notice'),
      'Verify signed notice': main('Valid signed notice?'),
      'Valid signed notice?': main(
        'Read authoritative notice',
        'Reject invalid notice',
      ),
      'Read authoritative notice': main('Match seller scope and source'),
      'Match seller scope and source': main('Acknowledge durable notice'),
      'Acknowledge durable notice': main('Pending in this workflow?'),
      'Recover seller notifications': main('Capture current seller intents'),
      'Capture current seller intents': main('Check capture response'),
      'Check capture response': main('Read pending seller notices'),
      'Read pending seller notices': main('Expand pending notices'),
      'Expand pending notices': main('Pending in this workflow?'),
      'Pending in this workflow?': {
        main: [
          [
            target(
              family === 'BILLING'
                ? 'Allowlist scoped PDF path'
                : 'Generate delivery claim',
            ),
          ],
          [],
        ],
      },
      ...(family === 'BILLING'
        ? {
            'Allowlist scoped PDF path': main('Read scoped PDF'),
            'Read scoped PDF': main('Bound PDF before claiming'),
            'Bound PDF before claiming': main('Generate delivery claim'),
          }
        : {}),
      'Generate delivery claim': main('Claim seller delivery'),
      'Claim seller delivery': main('Check claim response'),
      'Check claim response': main('First confirmed delivery claim?'),
      'First confirmed delivery claim?': {
        main: [[target('Prepare scoped message')], []],
      },
      'Prepare scoped message': main('Send seller email'),
      'Send seller email': main(
        'Record provider acknowledgement',
        'Record uncertain provider outcome',
      ),
      'Record provider acknowledgement': main('Check outcome persistence'),
      'Record uncertain provider outcome': main('Check outcome persistence'),
    },
    settings: {
      executionOrder: 'v1',
      timezone: 'Asia/Ho_Chi_Minh',
      saveDataErrorExecution: 'none',
      saveDataSuccessExecution: 'none',
      saveManualExecutions: false,
      executionTimeout: 120,
    },
    pinData: {},
  };
  await writeFile(
    new URL(
      `./workflows/orca-wf${number}-seller-notifications.json`,
      import.meta.url,
    ),
    await format(JSON.stringify(wf), { parser: 'json' }),
  );
}

const edgeBase = `${origin}/api/v1/seller-notification-edge`;
const edgeCredentials = {
  httpHeaderAuth: {
    id: 'orca-seller-notification-edge-placeholder',
    name: 'ORCA Seller Notification Edge',
  },
};
const edgeHttp = (id, name, x, y, route, body) => ({
  ...http(id, name, x, y, `${edgeBase}/${route}`, 'POST', body, {
    timeout: 30000,
    ...(route === 'outcome'
      ? { response: { response: { neverError: false } } }
      : {}),
  }),
  credentials: edgeCredentials,
});

for (const [number, family, label] of [
  ['11', 'BILLING', 'invoices and payout review'],
  ['13', 'ORDERS', 'held and backordered orders'],
]) {
  const outcomeBody = (status) =>
    `={{ JSON.stringify({ticket: $('Prepare scoped message').item.json.ticket, claimRef: $('Prepare scoped message').item.json.claimRef, status: '${status}'}) }}`;
  const wf = {
    id: `orcaWf${number}SharedSellerNoticesV1`,
    name: `ORCA WF-${number} shared — ${label}`,
    active: false,
    nodes: [
      node(
        'schedule',
        'Check for seller notices',
        'scheduleTrigger',
        1.2,
        0,
        0,
        {
          rule: { interval: [{ field: 'minutes', minutesInterval: 1 }] },
        },
      ),
      code(
        'cursor',
        'Read next seller cursor',
        220,
        0,
        "const state = $getWorkflowStaticData('global'); return [{json:{cursor:state.cursor ?? undefined}}];",
      ),
      edgeHttp(
        'poll',
        'Poll scoped notices',
        440,
        0,
        'poll',
        `={{ JSON.stringify({family: '${family}', cursor: $json.cursor}) }}`,
      ),
      code(
        'tickets',
        'Expand signed tickets',
        660,
        0,
        "const reply = $input.first().json; if (reply.success !== true || !Array.isArray(reply.data?.items)) throw new Error('SS1035.EDGE_POLL_FAILED'); const state = $getWorkflowStaticData('global'); state.cursor = reply.data.nextCursor ?? null; return reply.data.items.map(({ticket}) => ({json:{ticket}}));",
      ),
      node('ref', 'Generate delivery claim', 'crypto', 2, 880, 0, {
        action: 'generate',
        encodingType: 'uuid',
        dataPropertyName: 'claimRef',
      }),
      edgeHttp(
        'claim',
        'Claim scoped notice',
        1100,
        0,
        'claim',
        '={{ JSON.stringify({ticket:$json.ticket, claimRef:$json.claimRef}) }}',
      ),
      code(
        'message',
        'Prepare scoped message',
        1320,
        0,
        `${sellerNotificationMessage.toString()}\nconst output=[];for(const [index,item] of $input.all().entries()){const reply=item.json;if(reply.success!==true||typeof reply.data?.shouldSend!=='boolean'){console.warn('SS1035.EDGE_CLAIM_FAILED');continue;}if(!reply.data.shouldSend)continue;const claim=reply.data.notice;const original=$('Generate delivery claim').itemMatching(index).json;const message={json:{...sellerNotificationMessage({success:true,data:claim},'${family}'),ticket:original.ticket,claimRef:claim.claimRef},pairedItem:{item:index}};${family === 'BILLING' ? "const bytes=Buffer.from(reply.data.documentBase64,'base64');if(bytes.length>4194304||bytes.subarray(0,5).toString()!=='%PDF-')throw new Error('SS1035.INVALID_PDF');message.binary={document:await this.helpers.prepareBinaryData(bytes,'orca-'+claim.payload.resourceId+'.pdf','application/pdf')};" : ''}output.push(message);}return output;`,
      ),
      node(
        'send',
        'Send seller email',
        'emailSend',
        2.1,
        1540,
        0,
        {
          fromEmail: 'notifications@example.invalid',
          toEmail: '={{ $json.recipient }}',
          subject: '={{ $json.subject }}',
          emailFormat: 'text',
          text: '={{ $json.text }}',
          options: family === 'BILLING' ? { attachments: 'document' } : {},
        },
        {
          credentials: {
            smtp: { id: 'orca-smtp-placeholder', name: 'ORCA SMTP' },
          },
          retryOnFail: false,
          onError: 'continueErrorOutput',
        },
      ),
      edgeHttp(
        'delivered',
        'Record provider acknowledgement',
        1760,
        -100,
        'outcome',
        outcomeBody('DELIVERED'),
      ),
      edgeHttp(
        'unknown',
        'Record uncertain provider outcome',
        1760,
        100,
        'outcome',
        outcomeBody('UNKNOWN'),
      ),
      code(
        'check',
        'Check outcome persistence',
        1980,
        0,
        "for (const {json} of $input.all()) if (json.success !== true || !['DELIVERED','UNKNOWN'].includes(json.data?.status)) throw new Error('SS1035.OUTCOME_UNAVAILABLE'); return $input.all();",
      ),
    ],
    connections: {
      'Check for seller notices': main('Read next seller cursor'),
      'Read next seller cursor': main('Poll scoped notices'),
      'Poll scoped notices': main('Expand signed tickets'),
      'Expand signed tickets': main('Generate delivery claim'),
      'Generate delivery claim': main('Claim scoped notice'),
      'Claim scoped notice': main('Prepare scoped message'),
      'Prepare scoped message': main('Send seller email'),
      'Send seller email': main(
        'Record provider acknowledgement',
        'Record uncertain provider outcome',
      ),
      'Record provider acknowledgement': main('Check outcome persistence'),
      'Record uncertain provider outcome': main('Check outcome persistence'),
    },
    settings: {
      executionOrder: 'v1',
      timezone: 'Asia/Ho_Chi_Minh',
      saveDataErrorExecution: 'none',
      saveDataSuccessExecution: 'none',
      saveManualExecutions: false,
      executionTimeout: 120,
    },
    pinData: {},
  };
  await writeFile(
    new URL(
      `./workflows/orca-wf${number}-shared-seller-notifications.json`,
      import.meta.url,
    ),
    await format(JSON.stringify(wf), { parser: 'json' }),
  );

  const push = {
    ...wf,
    id: `orcaWf${number}WebhookSellerNoticesV1`,
    name: `ORCA WF-${number} webhook — ${label}`,
    nodes: [
      node(
        'push',
        'Receive seller notices from BE',
        'webhook',
        2,
        0,
        0,
        {
          httpMethod: 'POST',
          path: `orca-wf${number}-notice-push`,
          authentication: 'headerAuth',
          responseMode: 'onReceived',
          options: {},
        },
        {
          webhookId: `orca-wf${number}-notice-push`,
          credentials: edgeCredentials,
        },
      ),
      code(
        'tickets',
        'Expand signed tickets',
        660,
        0,
        "const items = $input.first().json.body?.items; if (!Array.isArray(items) || items.length > 20 || items.some(item => typeof item?.ticket !== 'string' || item.ticket.length > 1024)) throw new Error('SS1035.INVALID_DISPATCH_BATCH'); return items.map(({ticket}) => ({json:{ticket}}));",
      ),
      ...wf.nodes.slice(4),
    ],
    connections: {
      'Receive seller notices from BE': main('Expand signed tickets'),
      ...Object.fromEntries(Object.entries(wf.connections).slice(3)),
    },
  };
  await writeFile(
    new URL(
      `./workflows/orca-wf${number}-webhook-seller-notifications.json`,
      import.meta.url,
    ),
    await format(JSON.stringify(push), { parser: 'json' }),
  );
}
