/** Internal server contract, never a request DTO. The caller must first recheck
 * the current receiving task, Warehouse Staff assignment, seller, version and
 * evidence ownership. No arbitrary URL, client prompt or client-selected model.
 */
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

export interface PackagingInference {
  suggestion: PackagingSuggestion;
  inputTokens: number;
  outputTokens: number;
}
