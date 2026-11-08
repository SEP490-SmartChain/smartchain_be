# orca CI/CD

## Supported flow

```text
feature/* -> pull request -> main -> production
```

There is one deployed runtime environment. A push to `main` runs the full quality gate, prepares
immutable `api`, `worker`, and `migrator` artifacts, verifies supply-chain evidence, backs up data,
applies migrations once, and deploys production. A manual run is allowed only from `main` and acts
as a force-rebuild path.

| Workflow                  | Responsibility                                                     |
| ------------------------- | ------------------------------------------------------------------ |
| `ci.yml`                  | Nx quality gate, dependency/security/workflow/Compose checks       |
| `reusable-node-ci.yml`    | Quality/E2E gate, migration check, Nx cache, affected Docker plan  |
| `reusable-docker.yml`     | Build affected images, reuse unchanged digests, scan/sign new ones |
| `cd.yml`                  | Validate `main`, prepare artifacts, and deploy production          |
| `reusable-vps-deploy.yml` | Verify artifacts, sync files, backup, deploy, and rollback         |
| `bootstrap-vps.yml`       | One-time `/srv/orca` and Docker-network bootstrap                  |

All jobs use GitHub-hosted `ubuntu-latest` runners. Each job receives a fresh VM; there is no
persistent runner to register on the VPS. See [GitHub-hosted runners](https://docs.github.com/en/actions/concepts/runners/github-hosted-runners).
Nx uses one parallel task, CodeQL uses one thread with a 3 GiB total memory budget, and Docker
builds one image at a time. The quality gate still generates the native Prisma client and verifies
engine loading from the built API/worker paths. Deployment and bootstrap connect to the VPS over
SSH with the configured known-hosts secret.

The PR filesystem scan installs Trivy 0.70.0 directly from its GitHub release and
verifies the archive against the release's SHA-256 checksum before running the
pinned scan action. This avoids the upstream installer's `get.trivy.dev` download
endpoint, which failed DNS resolution on the hosted runner. Scan severity,
secret detection, failure handling and SARIF output stay configured in `ci.yml`.

### CodeQL memory failures

The CodeQL job sets `CODEQL_RAM=3072` and `CODEQL_THREADS=1` for both initialization and analysis.
These supported environment variables override inherited runner settings in the pinned Action.
The RAM budget covers more than Java heap; `Java heap maximum: 808 MiB` with the former 2048 MiB
budget does not mean the host has run out of RAM. `free -h` after stopping the evaluator shows
memory released by the process, not its peak usage. Swap does not increase the evaluator's heap limit.

Start a new CI run on the commit containing this workflow update; pushing to an existing PR triggers
one. Rerunning the old failed run reuses its original commit and memory settings. Do not exclude
queries or suppress failures to work around an OOM. The 3 GiB budget is a tuning setting, not proof
that every database fits. If it still fails, inspect the job's runner resources and use a larger
runner with an appropriate evaluator budget.
[GitHub recommends at least 8 GB for small CodeQL codebases](https://docs.github.com/en/code-security/reference/code-scanning/codeql/hardware-resources-for-codeql).

## Affected Docker builds

For a `main` push, `reusable-node-ci.yml` compares the current commit with the most recent
successful `cd.yml` push on `main`. Nx maps that complete change range to the production
artifacts:

- Affected images are built, smoke-tested, scanned, given an SBOM/provenance, and signed.
- Unchanged images reuse the previously signed digest and receive the new commit tag. The workflow
  verifies that retagging did not change the digest.
- `api` and `worker` follow the Nx dependency graph. Prisma schema/migration changes also rebuild
  `migrator`; root dependency/build inputs force every artifact to rebuild.
- If no successful baseline exists or a previous registry tag is unavailable, the safe fallback is
  to rebuild. `workflow_dispatch` always rebuilds all three images.

`mock3pl` remains a local/dev project and participates in the code quality gate, but CD does not
publish or deploy it. Traefik routes `production-api` and the long-lived n8n service; it has no
Docker socket access.

## Cosign download failures

Build and deploy jobs use `scripts/install-cosign.sh` to install Cosign v2.5.2
from the official GitHub release. Linux amd64/arm64 checksums are pinned from the
previous installer action. Downloads retry up to three times after the initial
attempt, with connection and transfer timeouts, and report the final HTTP status
and curl exit code on failure. A failed download or checksum never installs or
executes the downloaded file; image signing and signature verification remain required.

Run `node --test scripts/install-cosign.test.mjs` for the installer regression tests.
The PR `Shell · Compose` job also downloads, verifies and runs the pinned binary
on its Linux runner, so the real installation is checked before release.
Repeated HTTP errors still fail the job; investigate the reported status rather than
bypassing signature or checksum verification. Run CI on the commit containing this
script update; rerunning an older run retains its original installer.

## GitHub Environment

Create one Environment named `production`. Enable required reviewers if the deployment needs a
manual approval after `main` passes the build stages.

Secrets:

- `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`
- `VPS_SSH_KNOWN_HOSTS` obtained from the VPS console/provider, not by scanning inside CI
- `GHCR_USERNAME`, `GHCR_READ_TOKEN` with read-only package permission

Variables:

- `DEPLOY_ROOT=/srv/orca`
- `VPS_SSH_PORT=22`
- `orca_API_HOST=api.example.com`

The VPS `/srv/orca/.env` defines the application/data secrets, `orca_API_HOST`, and
`TRAEFIK_ACME_EMAIL`, plus the n8n host and secrets, as shown in
`infrastructure/vps/.env.production.example`.

Protect `main` with pull requests, reviews, all checks from `ci.yml`, blocked force pushes, and
blocked deletion. Merging into `main` is the production release action.

## Database migration gate

CI applies all committed migrations to a clean PostgreSQL service. CD then verifies the dedicated
signed `migrator` image and runs `prisma migrate deploy` exactly once after the database backup and
before replacing API/worker containers. Never move migration commands into API/worker entrypoints.
Schema changes must remain backward compatible with the previous application version so rollback
is still possible.

The quality job provisions restricted application and worker logins only in its disposable
loopback `orca_test` database. Worker grants and RLS remain migration-owned. Inventory TTL
tests receive `INVENTORY_TEST_WORKER_URL` and use the disposable Redis service through port
`16379`; the other suites retain port `6379`. These test passwords are fixture values, not VPS secrets.
