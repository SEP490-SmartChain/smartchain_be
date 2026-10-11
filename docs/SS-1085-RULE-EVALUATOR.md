# SS-1085 — Allocation and carrier rule evaluation

SS-1085 is the evaluator subtask of SS-1080. It implements the pure rule decision
needed by UC-76 (allocation policies) and UC-96 (carrier policies), following BR-25:
matching seller contract exceptions precede global policies; within a level the
smallest priority wins, then the lexicographically smallest stable rule ID.

This delivery does not complete configuration screens or the entire parent ticket.
SS-1082/1084/1086 own CRUD, version activation/rollback, cache and the UI; SS-1088
owns simulation. P4 owns eligible warehouse ranking, allocation and reservations;
P5 owns service lookup, tariff computation and carrier booking. In particular,
`TOTAL_COST` selects a policy, not a computed quote or a global optimum.

## Public contract

Import `RuleEngine`, `RuleFacts`, `RoutingRuleSnapshot` and `RuleEvaluation` through
`@smartchain/rules`. `RulesModule` continues to export the injectable engine.
`evaluate('ALLOCATION' | 'CARRIER', facts)` remains synchronous and takes two arguments.
Its result is `{ ruleId, ruleVersion, action }`, or `null` when nothing applicable
matches. `ruleVersion` is additive to the previous result type. The result and action
are immutable copies; evaluation does not mutate input or create external effects.

The caller provides `facts.rules`, an array of server-loaded effective version
snapshots, and the verified seller `facts.tenantId`. Each snapshot contains:

- `id`, positive safe-integer `version`, `kind`, nonnegative safe-integer `priority`;
- `isEnabled` and `exceptionTenantId` (`null` for a global policy);
- `condition` and the action compatible with its kind.

The repository adapter must map `currentVersion` to `version`, `isActive` to
`isEnabled`, exclude deleted/legacy records and retain the active version's condition
and action consistently. A seller HTTP payload must never supply the effective
rules or override verified identity. The pure engine is not an authorization
boundary and this task does not add a rule-evaluation HTTP endpoint or DB loader.
BR-42 authorization and BR-53 audited activation must be enforced by the future
configuration use case. Validate warehouse/carrier existence through their owners'
public contracts before activating a configuration.

For compatibility, absent `facts.rules` means an empty effective set. Explicitly
invalid configuration throws; it is not treated as an empty set or a fallback.
No matching ALLOCATION policy returns `null` so the P4 consumer can apply BR-15's
nearest eligible warehouse fallback. Physical stock, capacity/calendar checks,
splits and FEFO stay in their owning services.

## Conditions and explicit units

Conditions are bounded data trees, never executable expressions:

```json
{
  "kind": "ALL",
  "conditions": [
    { "kind": "PREDICATE", "field": "provinceCode", "operator": "IN", "values": ["01", "48"] },
    { "kind": "PREDICATE", "field": "weightG", "operator": "LTE", "value": 2000 }
  ]
}
```

`ALL` and `ANY` combine conditions. An empty `ALL` deliberately means unconditional;
an empty `ANY` is invalid. Predicates allow `EXISTS`, `EQ`, `NE`, `IN` and `NOT_IN`;
numeric fields additionally allow `GT`, `GTE`, `LT` and `LTE`. A missing fact never
matches, including negative comparisons such as `NE` and `NOT_IN`.

| Fact                                                  | Required representation                                                                                           |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `tenantId`, `provinceCode`, `wardCode`, `warehouseId` | Nonempty strings, maximum 128 characters, no surrounding whitespace. Administrative codes preserve leading zeros. |
| `weightG`, `itemCount`                                | Nonnegative safe integers; grams and item counts respectively.                                                    |
| `codAmountVnd`                                        | Canonical nonnegative integer string, at most 18 digits. Comparisons use `BigInt` without Number rounding.        |
| `isCod`                                               | Boolean, without string coercion.                                                                                 |

Unknown predicate fields/operators and unknown snapshot/action properties are rejected.
Trees have at most 8 levels, 100 nodes per rule and 50 children or membership values.
An evaluation accepts at most 500 snapshots, with unique IDs. Arrays must be dense
data arrays: skipped holes or accessors cannot turn a malformed condition into a match.

ALLOCATION actions allow `NEAREST_WAREHOUSE`, `EXPIRY_FIRST` or `TOTAL_COST` as the
single `strategy`. CARRIER actions contain `carrierServiceId` and an ordered
`fallbackServiceIds` array with at most 10 unique services, excluding the primary.
This rejects a local fallback cycle; activation must separately verify service
availability and any cross-rule references, if introduced by later work.

## Errors and verification

`RULES.INVALID_SNAPSHOT` and `RULES.INVALID_FACTS` are nonretryable VALIDATION
`ApplicationError`s with safe English/Vietnamese messages and no echoed payload.
The existing shared error mapper maps VALIDATION to HTTP 400 for future consumers;
the evaluator itself has no HTTP transport or new error envelope.

Run `npm exec nx -- run rules:test --runInBand --coverage` for deterministic unit
tests of decisions, boundary values, invalid configurations, seller precedence,
immutability and module injection. Unit tests have no network, real clock or DB.

Run `npm exec nx -- run rules:benchmark` for NFR-06 evidence. It builds the production
package and measures 5,000 evaluations for each of allocation matched, allocation
unmatched and carrier matched, with 50 active rules, nested conditions and exact VND
comparison. Snapshot validation is included in the timed call; startup, warmup and
assertions are excluded. It prints mean, p95 and maximum and checks the local p95
against 5ms. An isolated temporary module directory resolves compiled public aliases
and is removed afterwards. This local measurement does not establish deployment
latency or include future DB/Redis loading, allocation, rating or booking.

Local evidence on 11 October 2026 (Node v26.8.1, macOS arm64): 69 unit tests passed;
package coverage was 95.97% statements, 96.29% branches, 100% functions and 97.69%
lines. The benchmark measured:

| Case                 | Mean    | p95     | Maximum |
| -------------------- | ------- | ------- | ------- |
| Allocation matched   | 0.237ms | 0.284ms | 1.412ms |
| Allocation unmatched | 0.236ms | 0.279ms | 6.290ms |
| Carrier matched      | 0.251ms | 0.288ms | 1.481ms |

The unmatched case had an outlier above 5ms. These figures support the local p95
check; they do not establish that every evaluation meets NFR-06 on the target server.
