import type {
  Carrier,
  CarrierCredentialStatus,
  DeploymentEnvironment,
  Prisma,
  TenantCarrierCredential,
} from '@prisma/client';

import type { EncryptedPayload } from '../utils/credential-crypto.util';

export type CarrierSummaryRecord = Pick<
  Carrier,
  'id' | 'code' | 'name' | 'logoUrl' | 'isActive' | 'deletedAt'
>;

export type CarrierCredentialRecord = TenantCarrierCredential & {
  carrier: CarrierSummaryRecord;
};

export interface CarrierCredentialListFilters {
  readonly carrierId?: string;
  readonly environment?: DeploymentEnvironment;
  readonly status?: CarrierCredentialStatus;
}

export interface CreateCarrierCredentialRecord {
  readonly tenantId: string;
  readonly carrierId: string;
  readonly name: string;
  readonly environment: DeploymentEnvironment;
  readonly authType: Prisma.TenantCarrierCredentialUncheckedCreateInput['authType'];
  readonly encryptedCredentials: EncryptedPayload;
  readonly maskedPreview: string;
  readonly status?: CarrierCredentialStatus;
  readonly lastPingAt?: Date | null;
  readonly lastPingMessage?: string | null;
}

export interface UpdateCarrierCredentialRecord {
  readonly name?: string;
  readonly environment?: DeploymentEnvironment;
  readonly encryptedCredentials?: EncryptedPayload;
  readonly maskedPreview?: string;
  readonly status?: CarrierCredentialStatus;
  readonly lastPingAt?: Date | null;
  readonly lastPingMessage?: string | null;
}

export abstract class CarrierCredentialRepository {
  abstract findActiveCarrier(
    carrierId: string,
  ): Promise<CarrierSummaryRecord | null>;

  abstract findActiveCarriers(): Promise<readonly CarrierSummaryRecord[]>;

  abstract findById(
    tenantId: string,
    id: string,
  ): Promise<CarrierCredentialRecord | null>;

  abstract findByCarrierAndEnv(
    tenantId: string,
    carrierId: string,
    environment: DeploymentEnvironment,
  ): Promise<CarrierCredentialRecord | null>;

  abstract findAll(
    tenantId: string,
    filters?: CarrierCredentialListFilters,
  ): Promise<readonly CarrierCredentialRecord[]>;

  abstract create(
    data: CreateCarrierCredentialRecord,
  ): Promise<CarrierCredentialRecord>;

  abstract update(
    tenantId: string,
    id: string,
    data: UpdateCarrierCredentialRecord,
  ): Promise<CarrierCredentialRecord>;

  abstract softDelete(tenantId: string, id: string): Promise<void>;

  abstract updatePingResult(
    tenantId: string,
    id: string,
    data: {
      readonly status: CarrierCredentialStatus;
      readonly lastPingAt: Date;
      readonly lastPingMessage: string;
    },
  ): Promise<void>;
}
