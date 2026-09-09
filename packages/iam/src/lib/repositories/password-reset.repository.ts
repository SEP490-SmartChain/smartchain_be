import type {
  LoadRecipientResult,
  ResetClaimResult,
  ResetCommand,
  ResetOwner,
  ResetPreparation,
  ResetPrepared,
} from '../domain/password-reset.types';

export abstract class PasswordResetRepository {
  abstract findTarget(email: string): Promise<ResetOwner | null>;
  abstract prepare(input: ResetPreparation): Promise<ResetPrepared>;
  abstract loadReadyRecipient(
    command: ResetCommand & { readonly target: ResetOwner },
    leaseId: string,
  ): Promise<LoadRecipientResult>;
  abstract claim(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
  ): Promise<ResetClaimResult>;
  abstract markSent(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
  ): Promise<boolean>;
  abstract markSuppressed(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    code: string,
  ): Promise<boolean>;
  abstract recordFailure(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    code: string,
    isFinal: boolean,
  ): Promise<boolean>;
  abstract getDeliveryState(
    owner: ResetOwner,
    deliveryId: string,
  ): Promise<{ status: string; leaseId: string | null } | null>;
}
