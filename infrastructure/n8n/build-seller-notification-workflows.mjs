import { writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import {
  validateSellerNotification,
  matchSellerNotification,
  sellerNotificationMessage,
  sellerNotificationSession,
} from './seller-notification-mapping.mjs';

const origin = 'https://api.orcaaxis.tech';
const base = `${origin}/api/v1/seller-notifications`;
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
      authentication: 'none',
      sendHeaders: true,
      headerParameters: {
        parameters: [
          {
            name: 'Authorization',
            value:
              "={{ 'Bearer ' + $('Owner API session').first().json.accessToken }}",
          },
        ],
      },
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
        'login',
        'Authenticate Seller Owner',
        'httpRequest',
        4.2,
        500,
        220,
        {
          method: 'POST',
          url: `${origin}/api/v1/auth/login`,
          authentication: 'genericCredentialType',
          genericAuthType: 'httpCustomAuth',
          sendBody: true,
          specifyBody: 'json',
          jsonBody: JSON.stringify({ shortSession: true }),
          options: {
            timeout: 10000,
            redirect: { redirect: { followRedirects: false } },
            response: { response: { neverError: true } },
          },
        },
        {
          credentials: {
            httpCustomAuth: {
              id: 'orca-seller-login',
              name: 'ORCA Seller Login',
            },
          },
          retryOnFail: false,
          onError: 'continueRegularOutput',
        },
      ),
      code(
        'owner-session',
        'Owner API session',
        700,
        220,
        `${sellerNotificationSession.toString()}\nconst auth=sellerNotificationSession($input.first().json);const signed=$('Verify signed notice').isExecuted;const source=signed?$('Verify signed notice').first().json:{};return [{json:{...source,...auth,signedEntry:signed}}];`,
      ),
      condition(
        'entry-kind',
        'Signed entry?',
        900,
        220,
        '={{ $json.signedEntry === true }}',
      ),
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
        'Authenticate Seller Owner',
        'Reject invalid notice',
      ),
      'Read authoritative notice': main('Match seller scope and source'),
      'Match seller scope and source': main('Acknowledge durable notice'),
      'Acknowledge durable notice': main('Pending in this workflow?'),
      'Recover seller notifications': main('Authenticate Seller Owner'),
      'Authenticate Seller Owner': main('Owner API session'),
      'Owner API session': main('Signed entry?'),
      'Signed entry?': main(
        'Read authoritative notice',
        'Capture current seller intents',
      ),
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
