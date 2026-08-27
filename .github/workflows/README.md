# SmartChain CI/CD

## Supported flow

```text
feature/* -> pull request -> main -> staging
                                  |
                                  +-> promote the same SHA -> prod -> production
```

Production never rebuilds an image. It resolves the `sha-<commit>` images already exercised by
staging to immutable digests, verifies their keyless Cosign signatures and SBOMs, then deploys
those exact artifacts.

| Workflow                  | Responsibility                                                   |
| ------------------------- | ---------------------------------------------------------------- |
| `ci.yml`                  | Nx quality gate, dependency/security/workflow/Compose checks     |
| `reusable-docker.yml`     | Build `api`, `worker`, `mock3pl`; smoke, SBOM, provenance, sign  |
| `cd.yml`                  | Build once and deploy staging                                    |
| `cd-production.yml`       | Require successful staging for the same SHA and promote digests  |
| `reusable-vps-deploy.yml` | Verify artifacts, sync deployment files, backup, deploy/rollback |
| `bootstrap-vps.yml`       | One-time `/srv/smartchain` and Docker-network bootstrap          |

`mock3pl` is built and deployed only to staging. Production Compose intentionally contains only
`api` and `worker`, matching the runtime Package Diagram; the simulator artifact is still verified
during promotion because it belongs to the staging evidence for that commit.

Traefik is the long-lived edge proxy. It reads only the rendered file-provider routes and has no
Docker socket access. Only `production-api` and `staging-api` are routed; workers and `mock3pl`
remain internal processes/services.

## GitHub Environments

Create `staging` and `production`. Each environment needs independent values.

Secrets:

- `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`
- `VPS_SSH_KNOWN_HOSTS` obtained from the VPS console/provider, not by scanning inside CI
- `GHCR_USERNAME`, `GHCR_READ_TOKEN` with read-only package permission

Variables:

- `DEPLOY_ROOT=/srv/smartchain`
- `VPS_SSH_PORT=22`
- `SMARTCHAIN_API_HOST` (`staging-api...` or production `api...`)

The VPS `/srv/smartchain/.env` also defines both API hostnames and `TRAEFIK_ACME_EMAIL`, as shown
in `infrastructure/vps/.env.production.example`.

Protect `main` with required CI checks. Protect `prod` against force-push/deletion and only
fast-forward it to a SHA from `main` that has completed `cd.yml` successfully.

## Deliberate migration gate

The current Prisma schema/client are still scaffold code and Prisma is not installed in the
workspace. Therefore the deploy workflow performs a verified PostgreSQL backup but does not claim
to run migrations. Before the first executable migration is merged, add a dedicated signed
`migrator` image and insert `prisma migrate deploy` between backup and application deploy. Never run
migrations concurrently from API/worker entrypoints.
