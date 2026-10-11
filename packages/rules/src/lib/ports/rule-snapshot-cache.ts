import type { RoutingRuleSnapshot } from '../domain/rule-engine.types';

/** Immutable version entries only. Effective pointers and access are always checked in PostgreSQL. */
export abstract class RuleSnapshotCache {
  abstract get(
    id: string,
    version: number,
  ): Promise<RoutingRuleSnapshot | null>;
  abstract put(snapshot: RoutingRuleSnapshot): Promise<void>;
}
