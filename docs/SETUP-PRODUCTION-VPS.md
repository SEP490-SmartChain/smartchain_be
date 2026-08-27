# Setup SmartChain on a VPS

This runbook follows the same long-lived-data / replaceable-application split used by EduRPG,
adapted for SmartChain's PostgreSQL, BullMQ Redis and MongoDB topology.

## 1. Runtime layout

```text
Internet -> Traefik (smartchain-edge) -> production-api / staging-api
                                        -> no direct database ports

production api + worker -> smartchain-data
staging api + worker + mock3pl -> smartchain-staging-data
```

Production runs only `api` and `worker`. `mock3pl` is a test simulator and must not be exposed as
a production carrier service. Redis uses AOF plus `noeviction` because BullMQ job state cannot be
discarded like an ordinary cache.

## 2. Prepare the server

Install Docker Engine and the Compose plugin. Create a non-root deployment user that can use
Docker. Open only SSH, 80/tcp, 443/tcp and 443/udp; PostgreSQL, Redis and MongoDB have no host
ports in production Compose.

Run the `Bootstrap SmartChain VPS` workflow once, or synchronize the repository and run:

```bash
sudo DEPLOY_USER=smartchain bash /srv/smartchain/infrastructure/vps/setup-vps.sh
```

The script creates:

- `/srv/smartchain` and `/var/backups/smartchain`;
- `smartchain-edge`, `smartchain-data`, `smartchain-staging-data` networks;
- protected `.env` and `.env.staging` files;
- the protected Traefik dynamic-route directory.

## 3. Configure environments

Copy values manually from:

- `infrastructure/vps/.env.production.example` to `/srv/smartchain/.env`;
- `infrastructure/vps/.env.staging.example` to `/srv/smartchain/.env.staging`.

Keep both real files mode `600`. Generate independent passwords/JWT secrets for staging and
production. `CREDENTIAL_ENCRYPTION_KEY` must be 64 hexadecimal characters.

The application URL uses the restricted `app_user`; `DIRECT_DATABASE_URL` uses the owner role for
administrative migration/backup work. After the database is created, provision the restricted role
and RLS using the reviewed SQL/migration procedure before accepting tenant traffic.

## 4. Start long-lived production data and Traefik

```bash
cd /srv/smartchain
docker compose -p smartchain-data \
  -f infrastructure/docker/docker-compose.data.yml --env-file .env up -d --wait
bash scripts/switch-domain.sh
```

Never run `down -v` against a data Compose project. Application deployment recreates only the
application project and leaves named data volumes alive.

Point `SMARTCHAIN_API_HOST` and `SMARTCHAIN_STAGING_API_HOST` DNS records to the VPS, and set
`TRAEFIK_ACME_EMAIL` to the address used for ACME registration. Traefik obtains and renews TLS
automatically. After a hostname change:

```bash
bash /srv/smartchain/scripts/switch-domain.sh
```

## 5. GitHub deployment settings

Configure the secrets and variables listed in `.github/workflows/README.md`. The pinned SSH host
key is mandatory; do not replace it with `StrictHostKeyChecking=no`.

Staging deployment automatically starts its isolated data layer. Production data must already be
healthy. Every deployment:

1. verifies immutable digest format, Cosign identity and SBOM;
2. synchronizes `infrastructure/` and `scripts/` to the VPS;
3. backs up PostgreSQL and MongoDB and validates both archives;
4. deploys containers and waits for Docker health;
5. lets Traefik discover the healthy API through its watched route configuration;
6. restores previous production image digests if health fails.

## 6. Backup and restore drill

Manual PostgreSQL + MongoDB backup:

```bash
ENV_FILE=/srv/smartchain/.env \
DATA_NETWORK=smartchain-data \
BACKUP_DIR=/var/backups/smartchain/production \
bash /srv/smartchain/scripts/backup-db.sh manual
```

Backups on the same VPS do not cover total machine loss. Configure the optional R2 variables or
another off-host copy. Test a restore into an isolated database before production launch; an
untested restore procedure is only an assumption.

## 7. Current limitation: migrations

Automatic migration is intentionally disabled while Prisma is not an installed dependency and the
schema contains no executable models/migrations. Before merging the first database migration:

- install and pin Prisma/client versions;
- build a dedicated migrator target containing schema and migrations;
- sign and verify that image like the application images;
- run `prisma migrate deploy` after backup and before application replacement;
- document expand/contract compatibility and rollback behavior.

Do not hide this limitation by invoking `npx prisma` from a production container or by putting
migration commands into API/worker entrypoints.
