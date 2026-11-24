# orca CI/CD

## Supported flow

```text
feature/* -> pull request -> main -> production
```

There is one deployed runtime environment. A release can run its quality gate locally before the
release PR. CD verifies a signed Git tag for the exact merge tree, then prepares immutable
`api`, `worker`, and `migrator`
artifacts, verifies supply-chain evidence, backs up data, applies migrations once, and deploys
production. A manual run is allowed only from `main` and runs the full gate and image rebuild.

### Release with local CI

1. Create the release head commit with `[skip ci]` in its body so this PR does not start a GitHub
   CI run. GitHub applies required PR checks if configured. Merge via the regular PR controls.
2. Compare `git merge-tree --write-tree origin/main HEAD` with `git rev-parse 'HEAD^{tree}'`.
   Continue only if they match. Generate Prisma Client, run `npm run check:local`, run the CI
   script regression tests and `packages/db/prisma/tests/run-context-postgres.sh --release`,
   then run `npm exec nx -- run db:rls` against its disposable database.
3. Use an approved SSH signing key to create a signed `local-ci/<HEAD SHA>` tag for `HEAD`.
   Its message is three lines in this order: `orca-local-ci-v1`, `base <origin/main SHA>`,
   `tree <tested tree SHA>`. Push the tag with the release branch. The public signer list is
   `.github/workflows/local-release-signers`.
4. Use a merge commit into `main` and give the merge commit a message without a GitHub skip
   directive. CD reuses the result only after verifying the tag's signer, release head, previous
   `main` commit and merged tree. Missing or invalid evidence runs the full CD quality gate.

| Workflow                  | Responsibility                                                     |
| ------------------------- | ------------------------------------------------------------------ |
| `ci.yml`                  | Nx quality gate, dependency/security/workflow/Compose checks       |
| `reusable-node-ci.yml`    | Quality/E2E gate, migration check and Nx cache                     |
| `reusable-docker.yml`     | Build affected images, reuse unchanged digests, scan/sign new ones |
| `cd.yml`                  | Validate `main`, prepare artifacts, and deploy production          |
| `reusable-vps-deploy.yml` | Verify artifacts, sync files, backup, deploy, and rollback         |
| `bootstrap-vps.yml`       | One-time `/srv/orca` and Docker-network bootstrap                  |

All jobs use runners registered for the project with the `self-hosted` label. See
[self-hosted runners](https://docs.github.com/en/actions/concepts/runners/self-hosted-runners).
Nx uses one parallel task, CodeQL uses one thread with a 3 GiB total memory budget, and Docker
builds one image at a time. The quality gate still generates the native Prisma client and verifies
engine loading from the built API/worker paths. Deployment and bootstrap connect to the VPS over
SSH with the configured known-hosts secret.

The PR dependency audit reads production dependency versions from `package-lock.json`.
The quality gate installs dependencies with `npm ci` and validates the lockfile against the manifest.

The PR filesystem scan extracts Trivy 0.70.0 from the official Docker Hub image,
pinned to its manifest digest. This avoids release asset downloads that returned
HTTP 504. The pinned scan action still uses the severity, secret detection,
failure handling and SARIF settings in `ci.yml`.

### CodeQL setup and memory

The CodeQL job requests the newest complete stable CodeQL 2.x bundle in the
GitHub runner tool cache, with a minimum version of 2.26.0. The Action resolves
the requested version from that cache before attempting a release download.
If the runner has no compatible bundle, the job uses the version linked to the
pinned Action.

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

For a `main` push, the Docker plan in `cd.yml` compares the current commit with the most recent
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

### Build cache on self-hosted runners

The quality job and Docker builds use `npm ci --prefer-offline` with the lockfile.
npm reads available packages from its cache and fetches missing entries. BuildKit
keeps the npm cache mount across Dockerfile stages. A reused image needs only the
Buildx CLI for registry operations. CD resolves its source tag once, retags the
immutable digest and checks the destination tag. A missing CLI or source digest
selects the full build path, where the pinned setup action runs.

By default each image uses its existing GitHub Actions build cache. Set the
repository variable `CD_PERSISTENT_BUILDKIT_CACHE=true` only when the build jobs
run on a persistent CD machine with a Docker daemon isolated from PR workloads.
The builder name includes the repository ID. BuildKit keeps local state between
jobs and uses one worker at a time. Its garbage collector targets 8 GB of cache,
reserves 1 GB for cache and aims to keep 5 GB of disk free. Active builds may
temporarily use more disk. Set the variable to `false` or remove it to use the
GitHub cache on the next run. The local cache volume stays on the host.

Compare Actions timings for PR dependency installation and for CD build and
reuse jobs separately. Compare the same target and platform on a cold build and
a subsequent warm build. Queue time and VPS backup duration are separate costs.

## Cosign download failures

Build and deploy jobs use `scripts/install-cosign.sh` to extract Cosign v2.5.2
from the official Sigstore image pinned by manifest digest. The script checks
the extracted Linux amd64/arm64 binary against a pinned SHA-256 before installing
it. Image signing and signature verification remain required.

Run `node --test scripts/install-cosign.test.mjs` for the installer regression tests.
The PR `Shell · Compose` job also downloads, verifies and runs the pinned binary
on its Linux runner, so the real installation is checked before release.
Run CI on the commit containing this script update. Rerunning an older run uses
the installer from that commit.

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

### Integration tests on pull requests

The quality job uses the PR diff and Nx affected projects to select catalog,
inventory, rules and the existing IAM integration groups. It logs its decision
in **Select PR integration groups**. Ordinary TypeScript changes under a
recognized business package and application unit-test changes can run a subset. Changes to application wiring,
IAM, DB, shared code, authorization rules, workflow or test configuration,
deletions, and unclassified paths run all four groups. A missing comparison
or unusable Nx result selects the full schedule. Docs-only changes can have
an empty domain list. Every PR still runs the separate disposable PostgreSQL
RLS acceptance test. Full CD runs execute all four groups.

Catalog unit tests exclude `*.integration.spec.ts`. The catalog integration
target owns those files and runs them serially against the CI database.
