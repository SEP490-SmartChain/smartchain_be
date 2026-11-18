// Seed script for MongoDB audit_logs and technical_request_logs
const { MongoClient } = require('mongodb');

async function main() {
  const url = 'mongodb://127.0.0.1:27017';
  const client = new MongoClient(url);

  try {
    await client.connect();
    console.log('Connected to MongoDB');
    const db = client.db('smartchain');

    // 1. Audit Logs
    const auditColl = db.collection('audit_logs');
    await auditColl.deleteMany({}); // clean previous demo logs

    const now = new Date();
    const demoLogs = [
      {
        user_id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
        action: 'USER_ROLE_ASSIGN',
        entity_type: 'USER',
        entity_id: 'd74aa7ea-7c65-4b37-ade2-35f87506e36b',
        before: { roleCodes: ['SELLER_STAFF'], version: 1 },
        after: {
          roleCodes: ['SELLER_STAFF'],
          reason: 'Gán vai trò nhân viên kho soạn hàng',
          version: 2,
        },
        outbox_event_id: '30000000-0000-4000-8000-000000000001',
        created_at: new Date(now.getTime() - 2 * 86400000),
      },
      {
        user_id: 'md5-orca-demo-platform-admin',
        action: 'PLATFORM_ROLE_GRANT',
        entity_type: 'PLATFORM_USER',
        entity_id: 'md5-orca-demo-platform-manager',
        before: { roleCodes: ['WAREHOUSE_STAFF'], version: 1 },
        after: {
          roleCodes: ['WAREHOUSE_MANAGER'],
          reason: 'Bổ nhiệm Trưởng kho Tân Bình',
          version: 2,
        },
        outbox_event_id: '30000000-0000-4000-8000-000000000002',
        created_at: new Date(now.getTime() - 5 * 86400000),
      },
      {
        user_id: 'md5-orca-demo-platform-admin',
        action: 'SELLER_STATUS_UPDATE',
        entity_type: 'SELLER',
        entity_id: 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
        before: { status: 'PENDING_APPROVAL', version: 1 },
        after: {
          status: 'ACTIVE',
          reason: 'Phê duyệt hồ sơ đối tác SmartChain Demoooo',
          version: 2,
        },
        outbox_event_id: '30000000-0000-4000-8000-000000000003',
        created_at: new Date(now.getTime() - 10 * 86400000),
      },
      {
        user_id: 'md5-orca-demo-platform-admin',
        action: 'WAREHOUSE_ZONE_MODIFY',
        entity_type: 'WAREHOUSE',
        entity_id: '244eb21f-4c97-431e-9ad4-b8c404a08fdc',
        before: { isActive: true, status: 'STORAGE', version: 1 },
        after: {
          isActive: true,
          status: 'STORAGE',
          reason: 'Mở rộng phân khu lưu trữ A1',
          version: 2,
        },
        outbox_event_id: '30000000-0000-4000-8000-000000000004',
        created_at: new Date(now.getTime() - 14 * 86400000),
      },
      {
        user_id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
        action: 'PASSWORD_RESET',
        entity_type: 'USER',
        entity_id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
        before: { version: 1 },
        after: { reason: 'Cập nhật mật khẩu định kỳ 90 ngày', version: 2 },
        outbox_event_id: '30000000-0000-4000-8000-000000000005',
        created_at: new Date(now.getTime() - 18 * 86400000),
      },
    ];

    await auditColl.insertMany(demoLogs);
    console.log(
      `Seeded ${demoLogs.length} audit logs into MongoDB collection "audit_logs"`,
    );

    // 2. Technical Request Logs
    const techColl = db.collection('technical_request_logs');
    await techColl.deleteMany({});

    const techLogs = [];
    const routes = [
      {
        route: '/v1/orders',
        method: 'GET',
        kind: 'API',
        outcome: 'ACCEPTED',
        statusCode: 200,
      },
      {
        route: '/v1/warehouse/inbound/scan',
        method: 'POST',
        kind: 'SCAN',
        outcome: 'ACCEPTED',
        statusCode: 200,
      },
      {
        route: '/v1/warehouse/picking/barcode',
        method: 'POST',
        kind: 'SCAN',
        outcome: 'ACCEPTED',
        statusCode: 200,
      },
      {
        route: '/v1/warehouse/inbound/scan',
        method: 'POST',
        kind: 'SCAN',
        outcome: 'REJECTED',
        statusCode: 400,
      },
      {
        route: '/v1/billing/statements',
        method: 'GET',
        kind: 'API',
        outcome: 'ACCEPTED',
        statusCode: 200,
      },
    ];

    for (let d = 0; d < 15; d++) {
      for (const r of routes) {
        techLogs.push({
          actorId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
          ownerScope: 'PLATFORM',
          tenantId: 'c9ff7a86-17fd-49ff-b3fa-bdb60afc94aa',
          warehouseId: '244eb21f-4c97-431e-9ad4-b8c404a08fdc',
          kind: r.kind,
          route: r.route,
          method: r.method,
          outcome: r.outcome,
          statusCode: r.statusCode,
          durationMs: Math.floor(Math.random() * 200) + 30,
          correlationId:
            '40000000-0000-4000-8000-' + String(d).padStart(12, '0'),
          createdAt: new Date(
            now.getTime() - d * 86400000 - Math.random() * 36000000,
          ),
        });
      }
    }

    await techColl.insertMany(techLogs);
    console.log(
      `Seeded ${techLogs.length} technical logs into MongoDB collection "technical_request_logs"`,
    );
  } finally {
    await client.close();
  }
}

main().catch(console.error);
