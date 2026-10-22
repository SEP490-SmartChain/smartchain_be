/** Server-only contract. Receiving owns live authorization and verified bytes. */
export interface AuthorizedPackagingImage {
  actorOwnerRef: string;
  tenantId: string;
  warehouseId: string;
  sourceRefId: string;
  sourceVersion: string;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  bytes: Uint8Array;
}
export interface PackagingSuggestion {
  lotText: string | null;
  expiryText: string | null;
  confidence: number;
}
export type AiPackagingResult =
  | {
      status: 'PENDING';
      inferenceId: string;
      model: string;
      requiresHumanReview: true;
      suggestion: PackagingSuggestion;
    }
  | {
      status: 'DISABLED' | 'QUOTA_EXCEEDED' | 'UNAVAILABLE';
      manualEntryAvailable: true;
    };

export abstract class PackagingAi {
  abstract isEnabled(): boolean;
  abstract readPackaging(
    input: AuthorizedPackagingImage,
  ): Promise<AiPackagingResult>;
}
