# SmartChain

Nền tảng điều phối kho vận và quản trị quy tắc động — Logistics Orchestrator SaaS.
Monorepo Nx, kiến trúc Modular Monolith, hàng đợi BullMQ.

> Repo này bắt nguồn từ `nrwl/nestjs-template`. Trước khi commit đầu tiên, nhớ
> trỏ lại remote: `git remote set-url origin <repo-cua-nhom>`.

---

## Tài liệu nội bộ

| Tài liệu                                                       | Dành cho                                                         |
| -------------------------------------------------------------- | ---------------------------------------------------------------- |
| [`docs/DEVELOPMENT-WORKFLOW.md`](docs/DEVELOPMENT-WORKFLOW.md) | Quy trình code, đặt tên nhánh, commit, PR, staging và production |
| [`AGENTS.md`](AGENTS.md)                                       | Quy tắc bắt buộc cho AI agent và quality gate                    |
| README trong từng `apps/` và `packages/`                       | Trách nhiệm, public API và ranh giới của từng module             |

Thành viên mới phải đọc Development Workflow trước khi tạo nhánh đầu tiên. README gốc này
giữ thông tin tổng quan và cách chạy dự án; quy trình làm việc chi tiết chỉ duy trì ở tài liệu
nội bộ để tránh hai bản hướng dẫn bị lệch nhau.

---

## Checkout và tạo nhánh

Tạo nhánh công việc mới từ `main`:

```bash
git fetch origin
git switch main
git pull --ff-only origin main
git switch -c feat/SC-142-order-allocation
```

Checkout nhánh đã tồn tại trên remote:

```bash
git fetch origin
git switch --track origin/feat/SC-142-order-allocation
```

Nếu nhánh đã có ở local, chỉ dùng `git switch feat/SC-142-order-allocation`. Tên nhánh theo
`<type>/<ticket>-<slug>` hoặc `<type>/<slug>`; type cho phép gồm `feat`, `fix`, `hotfix`,
`refactor`, `perf`, `test`, `docs`, `ci`, `chore`. Chi tiết và ví dụ nằm trong
[`docs/DEVELOPMENT-WORKFLOW.md`](docs/DEVELOPMENT-WORKFLOW.md).

### Kiểm tra nhánh chưa tin cậy trước khi chạy code

Với nhánh của thành viên trong team, mở PR trên GitHub và xem tab **Files changed** trước.
Chú ý các thay đổi ở `package.json`, lockfile, `.npmrc`, `.husky/`, `scripts/`, workflow và
Docker. Lần cài đầu có thể chặn lifecycle script (`preinstall`, `install`, `postinstall`,
`prepare`) bằng:

```bash
npm ci --ignore-scripts --no-audit --no-fund
```

Lệnh này **chưa đủ để bảo vệ khi chạy code**. ESLint/Jest/Nx config và test vẫn là JavaScript;
`npm run <tên>` còn tự gọi `pre<tên>` và `post<tên>` nếu chúng tồn tại. Quy trình đơn giản:

1. Nhánh của team: xem **Files changed**, đợi CI xanh, rồi mới chạy local.
2. Nhánh lạ hoặc PR đáng ngờ: không chạy trên máy cá nhân; để CI hoặc container/VM dùng một
   lần chạy, không cấp `.env`, SSH agent, token, cloud credential hay Docker socket.
3. Không dùng `sudo npm ...`, `--no-verify` hoặc chạy script chưa hiểu tác dụng.

Sau khi nhánh đã được review và tin cậy, cài đầy đủ để Husky/dependency setup đúng rồi chạy:

```bash
npm ci
npm run check:local
```

---

## Bắt đầu

```bash
# 1. Cài dependency (cấu trúc 3 app + 14 lib đã có sẵn trong repo)
npm ci

# 2. Hạ tầng
cp .env.example .env
docker compose up -d

# 3. Prisma + RLS
npx prisma migrate dev --name init --schema=packages/db/prisma/schema.prisma
psql "$DIRECT_DATABASE_URL" -f scripts/sql/00-rls-bootstrap.sql

# 4. Kiểm tra
npx nx graph
npx nx run-many -t lint
```

---

## Cấu trúc

```text
smartchain_be/                      # Nx monorepo — 3 app + 14 lib
├── apps/                           # Nx tag: type:app  (app KHÔNG import app)
│   ├── api/                        # [01] scope:api    — HTTP đồng bộ: JWT, RBAC, validate DTO,
│   │                               #                     set RLS context, ghi DB + outbox, đẩy job.
│   │                               #                     KHÔNG gọi 3PL trong đường đi của request.
│   ├── worker/                     # [02] scope:worker — BullMQ consumer. Allocation, rating, dispatch,
│   │                               #                     retry/circuit breaker/fallback, tracking,
│   │                               #                     đối soát, fan-out. DUY NHẤT được gọi API 3PL.
│   ├── mock3pl/                    #      scope:mock   — giả lập 3PL có fault injection (dev/test)
│   └── api-e2e/                    #      e2e smoke test cho apps/api
└── packages/
    ├── iam/                        # [03] type:feature — tenant, user, role, RBAC, session, super admin
    ├── catalog/                    # [04] type:feature — kho logic, SKU, carrier, rate card, BYOA credential
    ├── inventory/                  # [05] type:feature — tồn kho đa điểm, giữ chỗ nguyên tử, sổ cái
    ├── rules/                      # [06] type:feature — rule engine JSON, version/rollback, simulator
    ├── rating/                     # [07] type:feature — chargeable weight + rating engine nội bộ
    ├── orders/                     # [08] type:feature — ingest đơn, import Excel, idempotency
    ├── allocation/                 # [09] type:feature — chọn kho, tách đơn con, phân bổ COD
    ├── dispatch/                   # [10] type:feature — tạo vận đơn 3PL, retry/CB/fallback, redispatch
    ├── tracking/                   # [11] type:feature — webhook 3PL, chuẩn hoá trạng thái, SLA alert
    ├── fanout/                     # [12] type:feature — phát domain event ra subscriber (ERP, n8n, notify)
    ├── reconciliation/             # [13] type:feature — đối soát cước, dispute, xuất báo cáo
    ├── platform/                   # [14] type:feature — dashboard, audit trail, log lỗi tích hợp
    ├── db/                         # [15] type:infra   — Prisma + PostgreSQL RLS + outbox, Mongoose
    └── shared/                     # [16] type:infra   — DTO, enum, domain event, error, port (đáy DAG)
```

Cấu trúc này ánh xạ 1-1 với **BE Package Diagram (Figure 3)**, Report 4 – SDD mục 1.2.2.
Mỗi thư mục có `README.md` ghi trách nhiệm và Nx tag của package đó.

`api` và `worker` dùng chung toàn bộ `packages/` — đó là lý do chọn monorepo.
Hai tiến trình, một codebase, không đồng bộ tay.

---

## Ranh giới module

`eslint.config.mjs` khai báo `depConstraints` cho từng lib. Đồ thị phụ thuộc phải
là DAG, và ESLint fail build nếu import sai chiều.

Kiểm chứng trong 30 giây — thêm vào `packages/iam/src/lib/services/iam.service.ts`:

```ts
import { DispatchService } from '@smartchain/dispatch';
```

rồi `npx nx lint iam`. **Phải** báo lỗi. Nếu không, kiểm tra xem còn sót luật
catch-all `{ sourceTag: '*', onlyDependOnLibsWithTags: ['*'] }` không — chính nó
vô hiệu hoá mọi ràng buộc phía trên.

Đây là câu trả lời cho _"Modular Monolith thì khác gì monolith thường?"_

---

## Lệnh hay dùng

| Lệnh                                  | Việc                        |
| ------------------------------------- | --------------------------- |
| `npx nx graph`                        | Xem đồ thị phụ thuộc        |
| `npx nx serve api`                    | Chạy API ở chế độ watch     |
| `npx nx serve worker`                 | Chạy worker                 |
| `npx nx affected -t lint test build`  | Chỉ chạy trên phần thay đổi |
| `npx nx run-many -t test`             | Test toàn bộ                |
| `docker compose --profile app up -d`  | + api, worker, mock3pl      |
| `docker compose --profile demo up -d` | + n8n (control plane)       |

---

## CI/CD

| Workflow                  | Kích hoạt       | Việc                                                                     |
| ------------------------- | --------------- | ------------------------------------------------------------------------ |
| `ci.yml`                  | pull request    | Quality gate + lint PR title/workflow + dependency audit + security scan |
| `cd.yml`                  | push `main`     | Quality gate → build 3 image một lần → deploy staging                    |
| `cd-production.yml`       | push `prod`     | Xác minh commit đã staging xanh → promote đúng artifact lên production   |
| `reusable-node-ci.yml`    | `workflow_call` | Lint, typecheck, test, build. Có Postgres + Redis service                |
| `reusable-docker.yml`     | `workflow_call` | Build + push GHCR + SBOM + smoke test + Trivy image                      |
| `reusable-vps-deploy.yml` | `workflow_call` | Deploy VPS và health-check đúng GitHub Environment                       |

Tạo hai GitHub Environments: `staging` và `production`. Mỗi environment phải có bộ secret
độc lập: `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `GHCR_USERNAME`, `GHCR_PAT` (scope
`read:packages`) và `HEALTH_URL`. Bật required reviewer cho `production` nếu GitHub plan
hỗ trợ.

Environment variables dùng chung tên nhưng được khai riêng cho từng môi trường:
`DEPLOY_ROOT=/srv/smartchain` và `VPS_SSH_PORT=22`.

Luồng branch là `feat/* → PR → main → staging`, sau khi xác nhận staging thì fast-forward
commit đó sang `prod → production`. Production không build lại; workflow kiểm tra commit đã
có trong `main`, staging của chính SHA đó đã xanh và đủ ba image immutable trước khi deploy.

Trên VPS, provision `docker-compose.staging.yml`, `docker-compose.prod.yml`, `.env.staging`
và `.env.production` vào `/srv/smartchain`. Hai env file phải trỏ tới database/Redis/Mongo,
bucket và domain riêng. Workflow dùng Compose project `smartchain-staging` và
`smartchain-production` để hai stack không ghi đè nhau. Mặc định API dùng port `3001` ở
staging và `3000` ở production; mock 3PL dùng `3101` và `3100`.

### Quy ước commit

Commit và tiêu đề PR dùng `type(scope): mô tả`. Type hợp lệ: `feat`, `fix`, `docs`,
`perf`, `refactor`, `test`, `build`, `ci`, `chore`, `revert`. Scope là tùy chọn;
ví dụ `feat(orders): add allocation endpoint` hoặc `docs: update deployment guide`.

Husky chạy `lint-staged` và `npm run check:local` trước commit, kiểm tra lại quality gate
trước push, đồng thời từ chối commit message sai định dạng. Không dùng `--no-verify` để
bỏ qua lỗi; sửa lỗi rồi commit lại.

**Đã cắt có chủ đích** so với template CI/CD gốc: reproducible build verification,
multi-arch arm64, cosign signing, release-please và matrix Node 22/24.
Lý do và câu trả lời cho hội đồng: xem `docs/` hoặc SRS Mục 2.

---

## Ba cái bẫy sẽ mất nhiều giờ nếu không biết trước

**RLS không áp dụng cho superuser và cho chủ sở hữu bảng.** Nếu ứng dụng kết nối
bằng chính role đã tạo bảng, bạn sẽ viết đủ policy, test thấy chạy ngon, mà RLS
chưa từng có hiệu lực. `scripts/sql/00-rls-bootstrap.sql` tạo role `app_user`
riêng và bật `FORCE ROW LEVEL SECURITY`. `DATABASE_URL` phải dùng role đó;
`DIRECT_DATABASE_URL` (role owner) chỉ dành cho migration.

**`set_config(..., false)` làm rò dữ liệu giữa các request.** Tham số thứ ba là
phạm vi: `true` = chỉ trong transaction, `false` = dính vào connection. Với
connection pool, `false` nghĩa là request sau dùng lại connection sẽ thừa hưởng
`tenant_id` của request trước. Lỗi này chỉ lộ ra khi có tải.

**Chỉ mục phức hợp phải bắt đầu bằng `tenant_id`.** RLS thêm điều kiện lọc theo
`tenant_id` vào mọi truy vấn. Chỉ mục không mở đầu bằng cột đó sẽ khiến Postgres
quét toàn bảng, và bạn sẽ kết luận sai rằng "RLS làm chậm hệ thống".

---

## Checklist ngày đầu

- [ ] `npx nx graph` hiện đủ 3 app + 14 lib
- [ ] `npx nx run-many -t lint` xanh
- [ ] Thử import sai chiều → ESLint **phải** báo lỗi
- [ ] `docker compose up -d` — cả 5 service healthy
- [ ] `npx prisma migrate dev` chạy được
- [ ] Chạy `00-rls-bootstrap.sql`; truy vấn không set context trả về **0 dòng**
- [ ] Pin digest base image trong `docker/Dockerfile.node`
      (`docker buildx imagetools inspect node:22-alpine --format '{{.Manifest.Digest}}'`)
- [ ] PR đầu tiên, CI xanh
- [ ] `docker compose --profile demo up -d` → n8n mở được ở `localhost:5678`
- [ ] Tắt n8n, xác nhận không có gì gãy (bài kiểm tra ranh giới control plane)
