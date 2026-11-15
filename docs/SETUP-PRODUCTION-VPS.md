# Setup orca on a VPS

This runbook follows the same long-lived-data / replaceable-application split used by EduRPG,
adapted for orca's PostgreSQL, BullMQ Redis and MongoDB topology.

## 1. Runtime layout

```text
Internet -> Traefik (orca-edge) -> production-api
                                      -> n8n:5678 (internal only)
                                      -> no direct database ports

production api + worker -> orca-data
```

The production NestJS processes are `api` and `worker`. n8n is an ORCA integration edge service
with its own long-lived Compose stack, started in section 4; it is not an Nx application.
Baseline UC-69, UC-70 and UC-146 use n8n for channel integration and seller reports. BR-46/NFR-15
require the core to keep working during connector outages, not the removal of n8n. Workflows use
scoped public APIs and signed events, without direct business database access.
`mock3pl` is a test simulator and must not be exposed as a production carrier service. Redis uses
AOF plus `noeviction` because BullMQ job state cannot be discarded like an ordinary cache.

## 2. Prepare the server

Install Docker Engine and the Compose plugin. Create a non-root deployment user that can use
Docker. Open only SSH, 80/tcp, 443/tcp and 443/udp; PostgreSQL, Redis and MongoDB have no host
ports in production Compose.

Run the `Bootstrap orca VPS` workflow once, or synchronize the repository and run:

```bash
sudo DEPLOY_USER=orca bash /srv/orca/infrastructure/vps/setup-vps.sh
```

The script creates:

- `/srv/orca` and `/var/backups/orca`;
- `orca-edge` and `orca-data` networks;
- one protected `.env` file;
- the protected Traefik dynamic-route directory.

## 3. Configure environments

Copy `infrastructure/vps/.env.production.example` to `/srv/orca/.env` and fill the values
manually. Keep the real file mode `600`. `CREDENTIAL_ENCRYPTION_KEY` must be 64 hexadecimal
characters.

The API process uses the restricted `app_user` role via `DATABASE_URL`; the asynchronous worker process uses the `orca_worker_app` role via `WORKER_DATABASE_URL`; and `DIRECT_DATABASE_URL` uses the database owner role for administrative migration/backup work.

### 3.0 Provision Production Database Roles & Secrets

Role creation is split across two steps:

- Prisma migration `20261005010000_orca_worker_principal_system_scope` creates `orca_worker_app` as `NOLOGIN` with no password.
- Prisma migration `20261006000000_orca_worker_least_privilege` grants that role only the table/column privileges the worker uses (see `docs/ORCA-WORKER-PRINCIPAL.md` §2). Do not re-grant `ALL TABLES` to it.
- `app_user` is **not** created by migrations. `scripts/sql/00-rls-bootstrap.sql` (run once as the database owner after `prisma migrate deploy`) creates it with the local-development password `app_password` if it does not exist yet. The script never resets the password of an existing role.

Because of that default, always rotate both passwords right after the bootstrap. Generate strong random passwords and set them via psql as database owner:

```sql
-- Generate strong cryptographically random passwords for production
ALTER ROLE app_user WITH LOGIN PASSWORD '<STRONG_RANDOM_PASSWORD_API>';
ALTER ROLE orca_worker_app WITH LOGIN PASSWORD '<STRONG_RANDOM_PASSWORD_WORKER>';
```

Store these passwords only in the protected `/srv/orca/.env` (or VPS secrets manager), never in the Git repository:

```dotenv
DATABASE_URL=postgresql://app_user:<STRONG_RANDOM_PASSWORD_API>@orcaaxis-postgres:5432/orcaaxis?schema=public
WORKER_DATABASE_URL=postgresql://orca_worker_app:<STRONG_RANDOM_PASSWORD_WORKER>@orcaaxis-postgres:5432/orcaaxis?schema=public
DIRECT_DATABASE_URL=postgresql://orcaaxis:<OWNER_PASSWORD>@orcaaxis-postgres:5432/orcaaxis?schema=public
```

### 3.1 Configure Cloudflare R2 uploads

Create the `orca-uploads` bucket and an R2 API token scoped to object read/write for
that bucket. Configure both S3 endpoints with the account endpoint shown by Cloudflare, not an R2
custom public domain:

```dotenv
S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_PRESIGN_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=orca-uploads
S3_ACCESS_KEY=<R2_ACCESS_KEY_ID>
S3_SECRET_KEY=<R2_SECRET_ACCESS_KEY>
S3_FORCE_PATH_STYLE=false
S3_PRESIGN_EXPIRES_SECONDS=900
S3_PRESIGN_RATE_LIMIT_MAX=10
S3_PRESIGN_RATE_LIMIT_WINDOW_SECONDS=60
```

The ERP catalog sync endpoint (`POST /api/v1/ingest/products`) has a per-tenant quota shared by all
of the tenant's API keys. The defaults allow about 12,000 SKUs per minute:

```dotenv
CATALOG_SYNC_RATE_LIMIT_MAX=120
CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS=60
```

Configure the bucket's CORS policy for the production frontend origin. The upload client sends a
`PUT` request with the exact `Content-Type` header returned by the presign endpoint:

```json
[
  {
    "AllowedOrigins": ["https://app.example.com"],
    "AllowedMethods": ["PUT", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

Keep the bucket private, including avatar and reconciliation objects. API tokens remain server-side;
browsers receive only short-lived, purpose-scoped and tenant-scoped presigned URLs. See Cloudflare's
[S3 credentials guide](https://developers.cloudflare.com/r2/api/tokens/) and
[presigned URL guide](https://developers.cloudflare.com/r2/api/s3/presigned-urls/).

## 4. Start long-lived production data, n8n and Traefik

```bash
cd /srv/orca
docker compose -p orca-data \
  -f infrastructure/docker/docker-compose.data.yml --env-file .env up -d --wait
docker compose -p orca-n8n \
  -f infrastructure/docker/docker-compose.n8n.yml --env-file .env up -d --wait
bash scripts/switch-domain.sh
```

Never run `down -v` against a data Compose project. Application deployment recreates only the
application project and leaves named data volumes alive.

The PostgreSQL and MongoDB administration ports bind only to the VPS loopback interface. For
temporary access from a developer machine, create an SSH tunnel instead of exposing either
database to the Internet:

```bash
ssh -N -p 26266 \
  -L 15432:127.0.0.1:15432 \
  -L 27018:127.0.0.1:27018 \
  root@YOUR_VPS_IP
```

TablePlus and local database tools then connect to PostgreSQL at `127.0.0.1:15432` and MongoDB at
`127.0.0.1:27018`. Prisma `generate` does not need a live database; only database operations such
as `migrate`, `db pull` and `db seed` require the tunnel. Redis remains internal-only.

Point the `orca_API_HOST` and `N8N_HOST` DNS records to the VPS, and set
`TRAEFIK_ACME_EMAIL` to the address used for ACME registration. Traefik obtains and renews TLS
automatically. n8n's port `5678` stays on `orca-edge` and is not published on the VPS;
clients use HTTPS on port `443`. After a hostname change:

```bash
bash /srv/orca/scripts/switch-domain.sh
```

### 4.1 Enable the pgAdmin 4 web interface

Point the `pgadmin.orcaaxis.tech` DNS record at the Traefik origin. The pgAdmin Compose project
bootstraps its login using `POSTGRES_USER` and `POSTGRES_PASSWORD` from `/srv/orca/.env`.

Set `PGADMIN_HOST=pgadmin.orcaaxis.tech` in `/srv/orca/.env`. The next production CD run starts the
`orca-pgadmin` Compose project, waits for its health check, then publishes the HTTPS route. If an
enabled pgAdmin fails to start, CD stops before the application rollout and keeps the existing
Traefik routes. To apply the configuration outside CD after the files are synchronized, run
`bash /srv/orca/scripts/switch-domain.sh`. The pgAdmin project uses a named volume for its
configuration and connects to PostgreSQL over `orca-data`. Only Traefik serves the web UI.

Sign in at `https://pgadmin.orcaaxis.tech` with `<POSTGRES_USER>@orcaaxis.tech` (for example,
`orcaaxis@orcaaxis.tech`) and `POSTGRES_PASSWORD`. In **Servers → Register → Server**, name the
server `ORCA Production` and use these connection settings.

| pgAdmin field        | Value                                                         |
| -------------------- | ------------------------------------------------------------- |
| Host name/address    | `orcaaxis-postgres`                                           |
| Port                 | `5432`                                                        |
| Maintenance database | `POSTGRES_DB` from `/srv/orca/.env` (default `orca` if unset) |
| Username             | `POSTGRES_USER` from `/srv/orca/.env`                         |
| Password             | `POSTGRES_PASSWORD` from `/srv/orca/.env`                     |

pgAdmin disables saving PostgreSQL connection passwords. The bootstrap credentials create the
pgAdmin account on first startup. When rotating `POSTGRES_PASSWORD`, change the existing web
account's password through pgAdmin as well.

To remove access, clear `PGADMIN_HOST`, rerun `switch-domain.sh`, then stop only the pgAdmin
service and remove its DNS record. Retain the volume to preserve pgAdmin settings.

```bash
cd /srv/orca
docker compose -p orca-pgadmin -f infrastructure/docker/docker-compose.pgadmin.yml \
  --env-file .env stop pgadmin
```

## 5. GitHub deployment settings

Configure the secrets and variables listed in `.github/workflows/README.md`. The pinned SSH host
key is mandatory; do not replace it with `StrictHostKeyChecking=no`.

Production data must already be healthy. Every push to `main` that passes the quality gate:

1. verifies immutable digest format, Cosign identity and SBOM;
2. synchronizes `infrastructure/` and `scripts/` to the VPS;
3. backs up PostgreSQL and MongoDB and validates both archives;
4. runs the signed migrator once with `prisma migrate deploy` on `orca-data`;
5. deploys containers and waits for Docker health;
6. lets Traefik discover the healthy API through its watched route configuration;
7. restores previous application image digests if health fails.

## 6. Removing legacy staging runtime

The deployment does not delete old staging data automatically. After the new production pipeline
is healthy and backups are verified, stop and remove only containers from the retired projects:

```bash
docker ps -aq --filter label=com.docker.compose.project=orca-staging \
  | xargs -r docker rm -f
docker ps -aq --filter label=com.docker.compose.project=orca-staging-data \
  | xargs -r docker rm -f
```

Do not remove staging volumes until their data is confirmed unnecessary. The old `.env.staging`
can be archived or deleted manually after that confirmation.

## 7. Backup and restore drill

Manual PostgreSQL + MongoDB backup:

```bash
ENV_FILE=/srv/orca/.env \
DATA_NETWORK=orca-data \
BACKUP_DIR=/var/backups/orca/production \
bash /srv/orca/scripts/backup-db.sh manual
```

Backups on the same VPS do not cover total machine loss. Configure the optional R2 variables or
another off-host copy. Test a restore into an isolated database before production launch; an
untested restore procedure is only an assumption.

## 8. Migration safety

`reusable-node-ci.yml` first applies every committed migration to a clean CI PostgreSQL database.
Production then runs the signed `migrator` image after backup and before replacing applications.
For every schema change:

- commit and review an executable migration; never use `db push`;
- use expand/contract so both old and new application versions can run during rollback;
- test restore and roll-forward procedures for destructive or long-running changes;
- verify enough free disk space exists for the pre-deploy backup.

Do not put migration commands into API/worker entrypoints. Application containers start in
parallel; migration remains a single explicit CD step.
