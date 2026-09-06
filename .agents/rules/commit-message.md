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

`api`, `worker`, `mock3pl`, `platform`, `iam`, `catalog`, `inventory`, `orders`, `rules`, `database`, `deps`, `ci`, `deploy`

## Examples

- `feat(iam): add email/password authentication`
- `fix(api): resolve CORS preflight error`
- `refactor(orders): extract allocation logic`
- `chore(deps): bump nestjs to v11`

## Anti-patterns (DO NOT do this)

- ❌ `feat: implement core IAM system with email/password authentication, JWT-based sessions, and role/permission guards` — too long, no scope
- ❌ Multi-line titles
- ❌ Omitting scope
