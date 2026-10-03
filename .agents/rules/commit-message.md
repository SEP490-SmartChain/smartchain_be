# Commit Message Rules

When generating commit messages, ALWAYS follow Conventional Commits format strictly:

## Format

```
type(scope): short description
```

## Rules

1. **Scope is MANDATORY** — never omit scope.
2. **Total title MUST be ONE line under 72 characters.**
3. **Description must be under 50 characters** — summarize ALL changes in one brief phrase, do NOT list each change.
4. **Imperative mood, lowercase start, no trailing period.**

## Valid Types

`feat`, `fix`, `docs`, `perf`, `refactor`, `test`, `build`, `ci`, `chore`, `revert`

## Valid Scopes

Use the module or responsibility actually changed. Existing project scopes include:

`api`, `worker`, `mock3pl`, `shared`, `db`, `iam`, `catalog`, `inventory`, `orders`, `allocation`,
`rules`, `rating`, `dispatch`, `tracking`, `fanout`, `reconciliation`, `uploads`, `platform`.

Cross-cutting scopes include `agents`, `docs`, `deps`, `ci`, `deploy`. Use `db` for Prisma,
migrations and DB integrity; `database` remains a historical scope. These examples are not a
closed whitelist; follow the actual changed scope and the title validator. ORCA is the product
baseline, while repository/package names and aliases keep their existing `smartchain` names.

## Examples

- `feat(iam): add email/password authentication`
- `fix(api): resolve CORS preflight error`
- `refactor(orders): extract allocation logic`
- `chore(deps): bump nestjs to v11`
- `docs(agents): align ORCA project instructions`

## Anti-patterns (DO NOT do this)

- ❌ `feat: implement core IAM system with email/password authentication, JWT-based sessions, and role/permission guards` — too long, no scope
- ❌ Multi-line titles
- ❌ Omitting scope
