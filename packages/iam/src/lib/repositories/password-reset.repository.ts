import type {
  RedeemPasswordInput,
  ResetCommand,
  ResetOwner,
  ResetPreparation,
  ResetPrepared,
  ResetRecipient,
  TokenLookupResult,
} from '../domain/password-reset.types';

export abstract class PasswordResetRepository {
  abstract findTarget(email: string): Promise<ResetOwner | null>;
  abstract prepare(input: ResetPreparation): Promise<ResetPrepared>;
  abstract loadReadyRecipient(
    command: ResetCommand & { readonly target: ResetOwner },
    now: Date,
  ): Promise<ResetRecipient | null>;
  abstract markPublished(
    owner: ResetOwner,
    deliveryId: string,
    now: Date,
  ): Promise<void>;
  abstract recordFailure(
    owner: ResetOwner,
    deliveryId: string,
    code: string,
    isFinal: boolean,
    now: Date,
  ): Promise<void>;
  abstract findTokenForRedemption(
    deliveryId: string,
  ): Promise<TokenLookupResult | null>;
  abstract redeemPassword(input: RedeemPasswordInput): Promise<void>;
}
