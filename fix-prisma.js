const fs = require('fs');
const path = 'packages/iam/src/lib/repositories/prisma-staff-account.repository.ts';
let code = fs.readFileSync(path, 'utf8');

code = code.replace(/create: \[\{ roleId: role\.id \}\],/g, "create: [{ roleId: role.id, tenantId: command.tenantId }],");
code = code.replace(/this\.toStaffAccount\(user\),/g, "this.toStaffAccount(user as any),");

fs.writeFileSync(path, code);
