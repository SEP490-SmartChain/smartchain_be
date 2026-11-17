import { Injectable } from '@nestjs/common';
import { isIP } from 'node:net';
import type { ContractSigningRequest, Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';
import { PrivateArtifactStorage } from '@orca/uploads';

import { expectedSnapshotTexts } from '../adapters/orca-template-layout';
import { record, string } from '../adapters/signnow-validation';
import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256 } from '../domain/commercial.rules';
import { SignNowPort, type SigningDocument } from '../ports/signnow.port';

interface FrozenSnapshot {
  readonly templateHash: string;
  readonly adminSignerEmail: string | null;
  readonly providerOwnerEmail: string;
  readonly compositionMode: string;
  readonly pdfTextSnapshot: boolean;
  readonly staticPdfText: boolean;
  readonly values: Readonly<Record<string, string>>;
}

function snapshotOf(request: ContractSigningRequest): FrozenSnapshot {
  if (sha256(canonicalJson(request.snapshot)) !== request.snapshotHash)
    throw commercialError(
      'SIGNING_SNAPSHOT_CHANGED',
      'The signing snapshot is inconsistent.',
    );
  const snapshot = record(request.snapshot);
  const values = Object.fromEntries(
    Object.entries(record(snapshot['values'])).map(([key, value]) => [
      key,
      string(value),
    ]),
  );
  return {
    templateHash: string(snapshot['templateHash']),
    adminSignerEmail:
      snapshot['adminSignerEmail'] == null
        ? null
        : string(snapshot['adminSignerEmail']),
    providerOwnerEmail: string(snapshot['providerOwnerEmail']),
    compositionMode: string(snapshot['compositionMode']),
    pdfTextSnapshot: snapshot['pdfTextSnapshot'] === true,
    staticPdfText: snapshot['staticPdfText'] === true,
    values,
  };
}

function matchingInvites(
  document: SigningDocument,
  ownerEmail: string,
  adminEmail: string | null,
) {
  const owner = document.invites.find(
    (item) =>
      item.roleId === document.roleId &&
      item.email.toLowerCase() === ownerEmail.toLowerCase(),
  );
  const admin = adminEmail
    ? document.invites.find(
        (item) =>
          item.roleId === document.adminRole?.id &&
          item.email.toLowerCase() === adminEmail,
      )
    : undefined;
  if (
    !owner ||
    (adminEmail && (!admin || admin.id === owner.id)) ||
    document.invites.length !== (adminEmail ? 2 : 1)
  )
    return null;
  return { owner, admin };
}

const UNSUCCESSFUL_INVITE_STATUSES = [
  'canceled',
  'cancelled',
  'skipped',
  'declined',
  'expired',
];

function haveInvitesClosed(document: SigningDocument): boolean {
  return (
    document.invites.some(({ status }) =>
      UNSUCCESSFUL_INVITE_STATUSES.includes(status),
    ) &&
    document.invites.every(
      ({ status }) =>
        status === 'fulfilled' || UNSUCCESSFUL_INVITE_STATUSES.includes(status),
    )
  );
}

@Injectable()
export class SigningVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signNow: SignNowPort,
    private readonly artifacts: PrivateArtifactStorage,
  ) {}

  private transaction<T>(
    tenantId: string,
    contractId: string,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.withSystemJobContext(
      'commercial_signing',
      'contract.update',
      work,
      { tenantId, jobId: contractId },
    );
  }

  private save(
    tenantId: string,
    contractId: string,
    request: ContractSigningRequest,
    data: Prisma.ContractSigningRequestUpdateManyMutationInput,
  ): Promise<ContractSigningRequest> {
    return this.transaction(tenantId, contractId, async (tx) => {
      const changed = await tx.contractSigningRequest.updateMany({
        where: { id: request.id, leaseUntil: request.leaseUntil },
        data,
      });
      if (changed.count !== 1)
        throw commercialError(
          'SIGNING_LEASE_LOST',
          'Another verifier owns this signing operation.',
        );
      const saved = await tx.contractSigningRequest.findUnique({
        where: { id: request.id },
      });
      if (!saved)
        throw commercialError(
          'SIGNING_REQUEST_NOT_FOUND',
          'Signing intent not found.',
          'NOT_FOUND',
        );
      return saved;
    });
  }

  private async currentOwner(
    tx: Prisma.TransactionClient,
    request: ContractSigningRequest,
  ): Promise<boolean> {
    const tenant = await tx.tenant.findUnique({
      where: { id: request.tenantId },
      select: { currentContractId: true, status: true, deletedAt: true },
    });
    const owner = await tx.user.findFirst({
      where: {
        id: request.createdByUserId,
        tenantId: request.tenantId,
        status: 'ACTIVE',
        deletedAt: null,
        email: request.signerEmail,
        emailVerifiedAt: { not: null },
      },
      select: { id: true },
    });
    const grants = await tx.userRole.findMany({
      where: {
        tenantId: request.tenantId,
        userId: request.createdByUserId,
        role: { deletedAt: null },
      },
      select: { role: { select: { code: true } } },
    });
    const roles = grants.map((grant) => grant.role.code);
    const hasValidScope =
      roles.includes('SELLER_OWNER') &&
      roles.every((role) => role === 'SELLER_OWNER' || role === 'SELLER_STAFF');
    return Boolean(
      owner &&
        hasValidScope &&
        tenant?.status === 'ACTIVE' &&
        !tenant.deletedAt &&
        tenant.currentContractId === request.contractId,
    );
  }

  async reconcile(
    tenantId: string,
    contractId: string,
    documentId: string,
  ): Promise<'WAITING' | 'COMPLETED' | 'STOPPED' | 'CLOSED'> {
    const row = await this.transaction(tenantId, contractId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM contract_signing_requests WHERE tenant_id=${tenantId}::uuid AND contract_id=${contractId}::uuid FOR UPDATE`;
      const found = await tx.contractSigningRequest.findFirst({
        where: { tenantId, contractId },
      });
      if (!found) return null;
      if (found.status === 'UNKNOWN' && !(await this.currentOwner(tx, found)))
        return null;
      if (found.documentId && found.documentId !== documentId)
        throw commercialError(
          'SIGNNOW_DOCUMENT_MISMATCH',
          'The candidate does not match the durable document mapping.',
        );
      if (
        found.status !== 'UNKNOWN' &&
        found.status !== 'FAILED' &&
        found.status !== 'CANCELLED'
      )
        return found;
      if (found.leaseUntil && found.leaseUntil > new Date()) return null;
      return tx.contractSigningRequest.update({
        where: { id: found.id },
        data: { leaseUntil: new Date(Date.now() + 120000) },
      });
    });
    if (!row) return 'WAITING';
    if (
      row.status !== 'UNKNOWN' &&
      row.status !== 'FAILED' &&
      row.status !== 'CANCELLED'
    )
      return this.process(tenantId, contractId);
    try {
      const snapshot = snapshotOf(row);
      if (row.providerEnvironment !== this.signNow.environment())
        throw commercialError(
          'SIGNNOW_ENVIRONMENT_CHANGED',
          'Restore the signing environment for this request.',
        );
      const candidate = await this.signNow.getDocument(
        documentId,
        row.signerRole,
        Boolean(snapshot.adminSignerEmail),
        snapshot.staticPdfText && row.stage === 'INVITE'
          ? row.templateId
          : undefined,
      );
      if (
        candidate.name !== `ORCA-${row.id}` ||
        candidate.ownerEmail.toLowerCase() !==
          snapshot.providerOwnerEmail.toLowerCase() ||
        candidate.originDocumentId !== row.templateId ||
        candidate.requiredSignatureFieldIds.length === 0
      )
        throw commercialError(
          'SIGNNOW_DOCUMENT_MISMATCH',
          'The candidate is not the provider copy created for this intent.',
        );
      let data: Prisma.ContractSigningRequestUpdateManyMutationInput;
      if (row.status !== 'UNKNOWN') {
        if (row.documentId !== documentId) return 'STOPPED';
        const isUninvitedCopy =
          row.stage === 'PREFILL' &&
          !row.attemptStartedAt &&
          candidate.invites.length === 0;
        const matched = matchingInvites(
          candidate,
          row.signerEmail,
          snapshot.adminSignerEmail,
        );
        if (
          !isUninvitedCopy &&
          (!matched ||
            (row.inviteId && row.inviteId !== matched.owner.id) ||
            !haveInvitesClosed(candidate))
        )
          return 'STOPPED';
        await this.save(tenantId, contractId, row, {
          status: 'CANCELLED',
          errorCode: 'COMMERCIAL.SIGNNOW_INVITES_CLOSED',
          leaseUntil: null,
        });
        return 'CLOSED';
      } else if (row.stage === 'COPY') {
        if (candidate.invites.length !== 0)
          throw commercialError(
            'SIGNNOW_DOCUMENT_MISMATCH',
            'An unprepared copy must not already have a signer invitation.',
          );
        data = {
          documentId,
          stage: 'PREFILL',
          status: 'PREPARING',
          attemptStartedAt: null,
          leaseUntil: null,
          errorCode: null,
        };
      } else if (row.stage === 'INVITE') {
        const invites = matchingInvites(
          candidate,
          row.signerEmail,
          snapshot.adminSignerEmail,
        );
        const values = expectedSnapshotTexts(
          snapshot.values,
          snapshot.compositionMode,
        );
        if (candidate.invites.length === 0) return 'STOPPED'; // No proof of a failed create; never issue another invite blindly.
        if (
          !invites ||
          Object.keys(candidate.texts).length !== Object.keys(values).length ||
          !Object.entries(values).every(
            ([key, value]) =>
              candidate.texts[key]?.locked &&
              candidate.texts[key]?.value === value &&
              (!snapshot.pdfTextSnapshot ||
                candidate.texts[key]?.renderedValue === value),
          )
        )
          throw commercialError(
            'SIGNNOW_SIGNER_MISMATCH',
            'The authoritative invitation does not match this intent.',
          );
        data = {
          inviteId: invites.owner.id,
          stage: 'VERIFY',
          status: 'IN_PROGRESS',
          attemptStartedAt: null,
          leaseUntil: null,
          errorCode: null,
        };
      } else return 'STOPPED';
      const linked = await this.transaction(tenantId, contractId, (tx) =>
        tx.contractSigningRequest.updateMany({
          where: { id: row.id, status: row.status, leaseUntil: row.leaseUntil },
          data,
        }),
      );
      if (linked.count !== 1) return 'WAITING';
      return this.process(tenantId, contractId);
    } finally {
      await this.transaction(tenantId, contractId, (tx) =>
        tx.contractSigningRequest.updateMany({
          where: { id: row.id, status: row.status, leaseUntil: row.leaseUntil },
          data: { leaseUntil: null },
        }),
      );
    }
  }

  /** One lease per request; the database transaction is closed before every provider call. */
  async process(
    tenantId: string,
    contractId: string,
  ): Promise<'WAITING' | 'COMPLETED' | 'STOPPED'> {
    const claimed = await this.transaction(tenantId, contractId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM contract_signing_requests WHERE tenant_id=${tenantId}::uuid AND contract_id=${contractId}::uuid FOR UPDATE`;
      const row = await tx.contractSigningRequest.findFirst({
        where: { tenantId, contractId },
      });
      if (!row)
        throw commercialError(
          'SIGNING_REQUEST_NOT_FOUND',
          'The durable signing intent was not found.',
          'NOT_FOUND',
        );
      if (row.status === 'COMPLETED') return row;
      if (
        ['FAILED', 'DECLINED', 'EXPIRED', 'CANCELLED', 'UNKNOWN'].includes(
          row.status,
        )
      )
        return row;
      if (!(await this.currentOwner(tx, row))) {
        return tx.contractSigningRequest.update({
          where: { id: row.id },
          data: {
            status: 'FAILED',
            errorCode: 'COMMERCIAL.SIGNER_SCOPE_REVOKED',
            leaseUntil: null,
          },
        });
      }
      const now = new Date();
      if (row.leaseUntil && row.leaseUntil > now) return null;
      // A dead worker after COPY/INVITE may have succeeded remotely. Do not create again with a new reference.
      if (row.attemptStartedAt && ['COPY', 'INVITE'].includes(row.stage)) {
        return tx.contractSigningRequest.update({
          where: { id: row.id },
          data: {
            status: 'UNKNOWN',
            errorCode: 'COMMERCIAL.SIGNNOW_OUTCOME_UNKNOWN',
            leaseUntil: null,
          },
        });
      }
      return tx.contractSigningRequest.update({
        where: { id: row.id },
        data: { leaseUntil: new Date(now.getTime() + 120000) },
      });
    });
    if (!claimed) return 'WAITING';
    let request: ContractSigningRequest = claimed;
    let unmappedCreate = false;
    if (request.status === 'COMPLETED') return 'COMPLETED';
    if (
      ['FAILED', 'DECLINED', 'EXPIRED', 'CANCELLED', 'UNKNOWN'].includes(
        request.status,
      )
    )
      return 'STOPPED';
    try {
      const snapshot = snapshotOf(request);
      if (request.providerEnvironment !== this.signNow.environment())
        throw commercialError(
          'SIGNNOW_ENVIRONMENT_CHANGED',
          'Restore the signing environment for this request.',
        );
      const templatePdf = await this.signNow.download(
        request.templateId,
        false,
        true,
      );
      if (sha256(templatePdf) !== snapshot.templateHash)
        throw commercialError(
          'SIGNNOW_TEMPLATE_CHANGED',
          'The published template changed. Publish a new agreement version.',
        );
      if (request.stage === 'COPY') {
        request = await this.save(tenantId, contractId, request, {
          attemptStartedAt: new Date(),
        });
        unmappedCreate = true;
        const documentId = await this.signNow.copyTemplate(
          request.templateId,
          `ORCA-${request.id}`,
        );
        request = await this.save(tenantId, contractId, request, {
          documentId,
          stage: 'PREFILL',
          attemptStartedAt: null,
        });
        unmappedCreate = false;
      }
      const documentId = request.documentId;
      if (!documentId)
        throw commercialError(
          'SIGNNOW_OUTCOME_UNKNOWN',
          'The document creation outcome requires reconciliation.',
        );
      if (request.stage === 'PREFILL') {
        await this.signNow.prefill(
          documentId,
          snapshot.values,
          snapshot.compositionMode,
          request.signerRole,
          Boolean(snapshot.adminSignerEmail),
          snapshot.staticPdfText,
        );
        const document = await this.signNow.getDocument(
          documentId,
          request.signerRole,
          Boolean(snapshot.adminSignerEmail),
          snapshot.staticPdfText ? request.templateId : undefined,
        );
        const expected = expectedSnapshotTexts(
          snapshot.values,
          snapshot.compositionMode,
        );
        if (
          document.name !== `ORCA-${request.id}` ||
          document.ownerEmail !== snapshot.providerOwnerEmail ||
          document.requiredSignatureFieldIds.length === 0 ||
          (snapshot.compositionMode === 'ORCA_REFERENCE_16_V1' &&
            (document.requiredSignatureFieldIds.length !== 1 ||
              !document.fieldNames.includes('seller_owner_signature'))) ||
          Object.keys(document.texts).length !== Object.keys(expected).length ||
          !Object.entries(expected).every(
            ([name, value]) =>
              document.texts[name]?.locked &&
              document.texts[name]?.value === value &&
              (!snapshot.pdfTextSnapshot ||
                document.texts[name]?.renderedValue === value),
          )
        ) {
          throw commercialError(
            'SIGNNOW_SNAPSHOT_MISMATCH',
            'The prepared PDF does not match the frozen commercial terms.',
          );
        }
        const original = await this.signNow.download(documentId, false);
        const key = `tenants/${tenantId}/contracts/${contractId}/original-${sha256(original)}.pdf`;
        const hash = await this.artifacts.putImmutable(
          key,
          original,
          'application/pdf',
        );
        request = await this.save(tenantId, contractId, request, {
          originalPdfKey: key,
          originalPdfHash: hash,
          stage: 'INVITE',
          attemptStartedAt: null,
        });
      }
      if (request.stage === 'INVITE') {
        const document = await this.signNow.getDocument(
          documentId,
          request.signerRole,
          Boolean(snapshot.adminSignerEmail),
          snapshot.staticPdfText ? request.templateId : undefined,
        );
        if (document.invites.length > 0)
          throw commercialError(
            'SIGNNOW_INVITE_ALREADY_EXISTS',
            'Reconcile the existing invite before issuing another.',
          );
        request = await this.save(tenantId, contractId, request, {
          attemptStartedAt: new Date(),
        });
        unmappedCreate = true;
        const adminRole = document.adminRole;
        if (snapshot.adminSignerEmail && !adminRole)
          throw commercialError(
            'SIGNNOW_TEMPLATE_INVALID',
            'The required ORCA signature role is missing.',
          );
        const inviteId = await this.signNow.createInvite(
          documentId,
          document.roleId,
          request.signerEmail,
          snapshot.adminSignerEmail && adminRole
            ? { roleId: adminRole.id, email: snapshot.adminSignerEmail }
            : undefined,
        );
        request = await this.save(tenantId, contractId, request, {
          inviteId,
          stage: 'VERIFY',
          status: 'IN_PROGRESS',
          attemptStartedAt: null,
        });
        unmappedCreate = false;
      }
      const document = await this.signNow.getDocument(
        documentId,
        request.signerRole,
        Boolean(snapshot.adminSignerEmail),
        snapshot.staticPdfText ? request.templateId : undefined,
      );
      const invites = matchingInvites(
        document,
        request.signerEmail,
        snapshot.adminSignerEmail,
      );
      if (
        !invites ||
        invites.owner.id !== request.inviteId ||
        document.name !== `ORCA-${request.id}` ||
        document.ownerEmail !== snapshot.providerOwnerEmail
      )
        throw commercialError(
          'SIGNNOW_SIGNER_MISMATCH',
          'The signer or document mapping changed.',
        );
      const expected = expectedSnapshotTexts(
        snapshot.values,
        snapshot.compositionMode,
      );
      if (
        document.requiredSignatureFieldIds.length === 0 ||
        Object.keys(document.texts).length !== Object.keys(expected).length ||
        !Object.entries(expected).every(
          ([name, value]) =>
            document.texts[name]?.locked &&
            document.texts[name]?.value === value &&
            (!snapshot.pdfTextSnapshot ||
              document.texts[name]?.renderedValue === value),
        )
      )
        throw commercialError(
          'SIGNNOW_SNAPSHOT_MISMATCH',
          'Signed commercial terms differ from the frozen agreement.',
        );
      const statuses = [
        invites.owner.status,
        ...(invites.admin ? [invites.admin.status] : []),
      ];
      if (!statuses.every((status) => status === 'fulfilled')) {
        const areInvitesClosed = haveInvitesClosed(document);
        await this.save(tenantId, contractId, request, {
          leaseUntil: null,
          // Provider callbacks remain immediate; fallback polling stays within the API budget.
          nextAttemptAt: new Date(Date.now() + 120000),
          errorCode: areInvitesClosed
            ? 'COMMERCIAL.SIGNNOW_INVITES_CLOSED'
            : null,
          ...(areInvitesClosed ? { status: 'CANCELLED' } : {}),
        });
        return areInvitesClosed ? 'STOPPED' : 'WAITING';
      }
      const history = await this.signNow.history(documentId);
      const signatures = history.filter(
        (event) =>
          event.email?.toLowerCase() === request.signerEmail.toLowerCase() &&
          ['added_signature', 'signed'].includes(event.event) &&
          ((!snapshot.adminSignerEmail && event.fieldId === null) ||
            (event.fieldId !== null &&
              document.requiredSignatureFieldIds.includes(event.fieldId))),
      );
      const adminFields = document.adminRole?.requiredSignatureFieldIds ?? [];
      const hasAdminEvidence =
        !snapshot.adminSignerEmail ||
        (adminFields.length > 0 &&
          adminFields.every((fieldId) =>
            history.some(
              (event) =>
                event.email?.toLowerCase() === snapshot.adminSignerEmail &&
                ['added_signature', 'signed'].includes(event.event) &&
                event.fieldId === fieldId,
            ),
          ));
      if (
        signatures.length === 0 ||
        !hasAdminEvidence ||
        (snapshot.adminSignerEmail &&
          !document.requiredSignatureFieldIds.every((fieldId) =>
            signatures.some((event) => event.fieldId === fieldId),
          ))
      )
        throw commercialError(
          'SIGNNOW_HISTORY_INCOMPLETE',
          'The authoritative signer audit trail is not yet available.',
          'DEPENDENCY_UNAVAILABLE',
        );
      const pdf = await this.signNow.download(documentId, true);
      const prefix = `tenants/${tenantId}/contracts/${contractId}`;
      const historyBytes = Buffer.from(canonicalJson(history));
      const signedPdfKey = `${prefix}/signed-${sha256(pdf)}.pdf`;
      const historyKey = `${prefix}/history-${sha256(historyBytes)}.json`;
      const signedPdfHash = await this.artifacts.putImmutable(
        signedPdfKey,
        pdf,
        'application/pdf',
      );
      const historyHash = await this.artifacts.putImmutable(
        historyKey,
        historyBytes,
        'application/json',
      );
      await this.transaction(tenantId, contractId, async (tx) => {
        await tx.$queryRaw`SELECT id FROM contract_signing_requests WHERE id=${request.id}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`;
        const current = await tx.contractSigningRequest.findUnique({
          where: { id: request.id },
        });
        if (!current || !(await this.currentOwner(tx, current)))
          throw commercialError(
            'SIGNER_SCOPE_REVOKED',
            'The current Seller Owner authority no longer matches this signature.',
            'AUTHORIZATION',
          );
        if (current.status === 'COMPLETED') return;
        if (
          current.leaseUntil?.getTime() !== request.leaseUntil?.getTime() ||
          current.documentId !== documentId ||
          current.inviteId !== request.inviteId
        )
          throw commercialError(
            'SIGNING_LEASE_LOST',
            'The signing mapping or verification lease changed.',
          );
        const acceptedAt = new Date();
        const contract = await tx.sellerContract.findUnique({
          where: { id: contractId },
        });
        if (
          !contract ||
          contract.contractKind !== 'STANDARD' ||
          contract.status !== 'DRAFT'
        )
          throw commercialError(
            'CONTRACT_STATE_CHANGED',
            'The agreement is no longer eligible for standard acceptance.',
          );
        const agreement = contract.agreementId
          ? await tx.commercialAgreement.findFirst({
              where: { id: contract.agreementId, retiredAt: null },
            })
          : null;
        if (!agreement)
          throw commercialError(
            'AGREEMENT_STALE',
            'The published agreement was retired before acceptance.',
          );
        await tx.contractSigningRequest.update({
          where: { id: current.id },
          data: {
            status: 'COMPLETED',
            completedAt: acceptedAt,
            signedPdfKey,
            signedPdfHash,
            historyKey,
            historyHash,
            leaseUntil: null,
            errorCode: null,
          },
        });
        const signatureIp =
          signatures.find((event) => event.ip && isIP(event.ip))?.ip ??
          current.acceptanceIp;
        await tx.contractAcceptance.create({
          data: {
            tenantId,
            contractId,
            signingRequestId: current.id,
            userId: current.createdByUserId,
            agreementVersionRef: contract.agreementVersionRef,
            snapshotHash: current.snapshotHash,
            signedPdfHash,
            historyHash,
            ip: signatureIp,
            acceptedAt,
          },
        });
        await tx.sellerContract.update({
          where: { id: contractId },
          data: {
            status: 'ACCEPTED',
            acceptedByUserId: current.createdByUserId,
            acceptedAt,
            signedEvidenceKey: signedPdfKey,
            version: { increment: 1 },
          },
        });
      });
      return 'COMPLETED';
    } catch (error) {
      const code =
        error instanceof ApplicationError
          ? error.code
          : 'COMMERCIAL.SIGNING_VERIFICATION_FAILED';
      if (code === 'COMMERCIAL.SIGNING_LEASE_LOST') return 'WAITING';
      const definitelyRejected = [
        'COMMERCIAL.SIGNNOW_ACCESS_DENIED',
        'COMMERCIAL.SIGNNOW_REQUEST_REJECTED',
      ].includes(code);
      const isUnknown = unmappedCreate && !definitelyRejected;
      const isRetryable =
        error instanceof ApplicationError &&
        ['DEPENDENCY_UNAVAILABLE', 'DEPENDENCY_TIMEOUT'].includes(
          error.category,
        ) &&
        !isUnknown;
      await this.save(tenantId, contractId, request, {
        status: isUnknown ? 'UNKNOWN' : isRetryable ? request.status : 'FAILED',
        errorCode: isUnknown ? 'COMMERCIAL.SIGNNOW_OUTCOME_UNKNOWN' : code,
        leaseUntil: null,
        nextAttemptAt: new Date(Date.now() + 60000),
        ...(definitelyRejected ? { attemptStartedAt: null } : {}),
      });
      return isRetryable ? 'WAITING' : 'STOPPED';
    }
  }
}
