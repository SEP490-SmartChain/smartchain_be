import { randomUUID } from 'node:crypto';

import type { PrismaService, OrcaRlsContext } from '@orca/db';

import type { InventoryClock } from '../adapters/inventory-clock';
import { ReceiptEvidenceService } from './receipt-evidence.service';

/** Disposable receipt fixture: exercise the real evidence flow with only storage I/O stubbed. */
export async function recordReceiptSessionEvidence(
  db: PrismaService,
  clock: InventoryClock,
  asnId: string,
  context: OrcaRlsContext,
) {
  const evidence = new ReceiptEvidenceService(
    db,
    {
      signUpload: async () => ({
        method: 'PUT' as const,
        uploadUrl: 'https://storage.example.test/putaway-receipt',
        expiresInSeconds: 900,
        headers: {},
      }),
      verify: async () => undefined,
      signDownload: async () => ({
        downloadUrl: 'https://storage.example.test/putaway-receipt',
        expiresInSeconds: 300,
      }),
    },
    { consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }) },
    clock,
  );
  const upload = await evidence.presign(
    asnId,
    null,
    {
      operationKey: randomUUID(),
      expectedRound: 1,
      contentType: 'image/png',
      fileSizeBytes: 68,
      sha256: 'a'.repeat(64),
    },
    { ...context, action: 'asn_evidence.create' },
  );
  await evidence.confirm(asnId, null, upload.evidence.id, {
    ...context,
    action: 'asn_evidence.update',
  });
}
