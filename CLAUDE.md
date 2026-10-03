# ORCA Backend — Claude instructions

Before analyzing, generating, editing, refactoring, or reviewing code, read `AGENTS.md` and the
entire [`docs/CODE-CONVENTIONS.md`](docs/CODE-CONVENTIONS.md). These instructions are mandatory.
Do not claim compliance without reading the complete file. If it cannot be read, stop modifying
code and report the problem.

ORCA requirements use the working Report 3 baseline recorded in
[`docs/SRS-SOURCE-MANIFEST.json`](docs/SRS-SOURCE-MANIFEST.json); approval status is not independently
verified. For business changes, read the relevant UC/BR/NFR and
[`docs/ORCA-SRS-TRACEABILITY.md`](docs/ORCA-SRS-TRACEABILITY.md). Keep existing repository names and aliases.

Before persistence, authorization or worker changes, read
[`docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md`](docs/ORCA-DB-IMPLEMENTATION-HANDOFF.md). ORCA migrations
have been tested only on disposable databases; application orchestration and RLS context helpers
still require implementation. A passing build is not evidence that the new workflows work.
Use the seven roles and two actor scopes in `AGENTS.md`; do not restore legacy role grants or
tenant-owned warehouse/BYOA assumptions. Preserve the quality gate and database safety rules.

n8n is part of ORCA as an integration edge connector: baseline UC-69, UC-70 and UC-146, with
BR-46/NFR-15 requiring core independence during connector outages. `api` and `worker` are the
two production NestJS processes, not the complete service inventory. n8n has a separate Compose
stack at `infrastructure/docker/docker-compose.n8n.yml`; absence from Nx projects does not mean
absence from the system. The old SmartChain D-05 removal decision is historical. Check actual
workflow implementation separately from Compose availability; use scoped APIs and signed events,
without direct writes to business databases or moving core transaction logic into workflows.

<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

# General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax

<!-- nx configuration end-->
