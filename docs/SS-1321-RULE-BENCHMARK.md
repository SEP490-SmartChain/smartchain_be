# SS-1321 — isolated rule-engine benchmark

## Scenario

Run `nx run rules:benchmark` from a clean checkout without installed `@orca/*`
workspace aliases. The benchmark must load the compiled production evaluator,
verify the selected rule for matched/unmatched allocation and carrier cases,
and enforce the existing local p95 < 5 ms target for 50 active rules.

The command failed before measurement because importing the rules package barrel
also loaded its Nest composition root and `@orca/db`. The benchmark only needs
the pure evaluator; it must not initialize database, Redis or transport modules.

## Change and scope

Load the compiled evaluator directly within the rules package. Preserve the
existing isolated shared alias, production build, warmup, facts, 5,000 samples,
selection assertions and timing threshold. No product permissions, AST behavior,
dependency, environment or database changes are needed.

This is local evaluator evidence. It excludes API/network, database/cache access,
and cross-owner UAT/peer review. It cannot by itself complete SS-1321.

## Local verification, 24 October 2026

`nx run rules:benchmark` passes on Node v26.8.1, macOS arm64, with 50 active
rules and 5,000 measured calls per case (validation included):

| Case                 | Mean     | p95      | Maximum  |
| -------------------- | -------- | -------- | -------- |
| Allocation matched   | 0.240 ms | 0.293 ms | 1.660 ms |
| Allocation unmatched | 0.226 ms | 0.234 ms | 0.675 ms |
| Carrier matched      | 0.238 ms | 0.251 ms | 0.308 ms |

These measurements describe this local run, not production hardware or an
end-to-end response-time guarantee. Full repository `npm run check:local` also
passes; database integration acceptance is recorded separately.
