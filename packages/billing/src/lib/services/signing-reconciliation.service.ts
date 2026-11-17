import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';

import { commercialError } from '../domain/commercial.errors';

/** Admin supplies a document candidate; the worker must prove its name, origin and signer before linking it. */
@Injectable()
export class SigningReconciliationService {
  constructor(private readonly prisma: PrismaService) {}
  async request(
    actor: AuthPrincipal,
    tenantId: string,
    id: string,
    documentId: string,
  ): Promise<{ queued: boolean }> {
    if (actor.actorScope !== 'PLATFORM' || !actor.roles.includes('ORCA_ADMIN'))
      throw commercialError(
        'ADMIN_REQUIRED',
        'Only Admin may request signing reconciliation.',
        'AUTHORIZATION',
      );
    if (!/^[a-f0-9]{40}$/i.test(documentId))
      throw commercialError(
        'SIGNNOW_DOCUMENT_INVALID',
        'Choose the provider document created for this signing reference.',
        'VALIDATION',
      );
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.update', { tenantId }),
      async (tx) => {
        const request = await tx.contractSigningRequest.findFirst({
          where: {
            id,
            tenantId,
            OR: [
              { status: 'UNKNOWN' },
              {
                status: { in: ['FAILED', 'CANCELLED'] },
                documentId: { not: null },
              },
              {
                status: 'COMPLETED',
                documentId: { not: null },
                signedPdfHash: { not: null },
                historyHash: { not: null },
              },
            ],
          },
        });
        if (!request)
          throw commercialError(
            'SIGNING_REQUEST_NOT_UNKNOWN',
            'Choose an uncertain signing request or a request with a known provider document.',
          );
        if (
          request.documentId &&
          request.documentId !== documentId.toLowerCase()
        )
          throw commercialError(
            'SIGNNOW_DOCUMENT_MISMATCH',
            'This intent already belongs to a different provider document.',
          );
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId,
              ownerScope: 'TENANT',
              aggregateType: 'contract',
              aggregateId: request.contractId,
              type:
                request.status === 'COMPLETED'
                  ? 'commercial.invoice_requested'
                  : 'commercial.signing_reconcile',
              payload: {
                version: '1.0',
                tenantId,
                contractId: request.contractId,
                requestId: id,
                documentId: documentId.toLowerCase(),
                actorPlatformUserId: actor.userId,
              },
            },
          ],
        });
        return { queued: true };
      },
    );
  }
}
