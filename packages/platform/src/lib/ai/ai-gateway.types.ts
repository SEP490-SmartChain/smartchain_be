import { type PackagingSuggestion } from '@orca/shared';
export type {
  AuthorizedPackagingImage,
  PackagingSuggestion,
  AiPackagingResult,
} from '@orca/shared';

export interface PackagingInference {
  suggestion: PackagingSuggestion;
  inputTokens: number;
  outputTokens: number;
}
