import type {
  ResetCommand,
  ResetOwner,
  ResetPreparation,
  ResetPrepared,
  ResetRecipient,
} from '../domain/password-reset.types';

export abstract class PasswordResetRepository {
  abstract findTarget(email: string): Promise<ResetOwner | null>;
  abstract prepare(input: ResetPreparation): Promise<ResetPrepared>;
  abstract loadReadyRecipient(
    command: ResetCommand & { readonly target: ResetOwner },
    now: Date,
  ): Promise<ResetRecipient | null>;
  abstract claim(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    now: Date,
  ): Promise<boolean>;
  abstract markSent(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    now: Date,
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
}
