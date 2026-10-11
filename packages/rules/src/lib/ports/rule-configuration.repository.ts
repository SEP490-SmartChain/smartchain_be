import type { OrcaDatabaseContext } from '@smartchain/db';
import type { CursorPaginatedData } from '@smartchain/shared';
import type {
  RuleDefinition,
  RuleRecord,
  RuleVersion,
} from '../domain/rule-configuration';
import type {
  RoutingRuleSnapshot,
  RuleType,
} from '../domain/rule-engine.types';

export type RuleContext = OrcaDatabaseContext & {
  readonly actorScope: 'PLATFORM';
};
export type RuleChange =
  | { readonly operation: 'EDIT'; readonly definition: RuleDefinition }
  | { readonly operation: 'PUBLISH' | 'DISABLE' | 'DELETE' }
  | { readonly operation: 'ROLLBACK'; readonly targetVersion: number };

export abstract class RuleConfigurationRepository {
  abstract list(
    context: RuleContext,
    query: { kind?: RuleType; cursor?: string; limit: number },
  ): Promise<CursorPaginatedData<RuleRecord>>;
  abstract get(context: RuleContext, id: string): Promise<RuleRecord>;
  abstract history(
    context: RuleContext,
    id: string,
    query: { cursor?: string; limit: number },
  ): Promise<CursorPaginatedData<RuleVersion>>;
  abstract create(
    context: RuleContext,
    definition: RuleDefinition,
    reason: string,
    operationKey?: string,
  ): Promise<RuleRecord>;
  abstract change(
    context: RuleContext,
    id: string,
    expectedVersion: number,
    change: RuleChange,
    reason: string,
  ): Promise<RuleRecord>;
  abstract reorder(
    context: RuleContext,
    entries: readonly {
      id: string;
      expectedVersion: number;
      priority: number;
    }[],
    reason: string,
  ): Promise<readonly RuleRecord[]>;
  abstract effective(
    context: RuleContext,
    kind: RuleType,
  ): Promise<readonly { id: string; version: number }[]>;
  abstract published(
    context: RuleContext,
    id: string,
    version: number,
  ): Promise<RoutingRuleSnapshot>;
  abstract definitionAt(
    context: RuleContext,
    id: string,
    version: number,
  ): Promise<RuleDefinition>;
}
