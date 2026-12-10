# ORCA Backend

Backend cung cấp API cho ứng dụng ORCA và xử lý các công việc nền của kho, vận chuyển và tài chính.
Ví dụ, khi kế toán tải bảng kê COD từ giao diện web, API tiếp nhận tệp và worker đối chiếu từng vận đơn.

**Chạy trên máy cá nhân:** chuẩn bị Node.js 22, npm 10 và Docker, sau đó làm theo
[hướng dẫn cài đặt lần đầu](#6-chạy-local) ngay trong repo này. Sau khi đã khởi tạo database,
dùng `npm run dev` để chạy API cùng worker. Mở [API health](http://localhost:3000/api/health)
để kiểm tra API đã phản hồi, rồi mở frontend trong một Terminal riêng.

ORCA là nền tảng SaaS đa tenant điều phối kho vận, tự động chọn kho và hãng vận chuyển,
theo dõi giao nhận, đối soát cước và tích hợp ERP/WMS/3PL. Backend được tổ chức dưới dạng Nx
monorepo theo kiến trúc Modular Monolith: một codebase, các package nghiệp vụ có ranh giới phụ
thuộc được kiểm tra tự động, với hai tiến trình NestJS production là `api` và `worker`.
Baseline ORCA còn có n8n làm integration edge, cấu hình bằng stack riêng; không tính n8n vào
danh sách Nx projects hoặc đưa orchestration giao dịch lõi sang workflow.

> [!IMPORTANT]
> [`docs/CODE-CONVENTIONS.md`](docs/CODE-CONVENTIONS.md) là nguồn sự thật đầy đủ về quy ước code.
> README này chỉ cung cấp overview và bản tóm tắt để onboarding; khi có khác biệt, phải tuân theo
> Code Conventions và cấu hình kiểm tra trong repository.

> [!NOTE]
> Repository hiện đã có khung kiến trúc, API foundation và hạ tầng CI/CD. Nhiều package nghiệp vụ
> vẫn ở mức scaffold; Prisma schema và migration đã được CI kiểm tra và chạy qua migrator image
> riêng trước mỗi application deployment.

## 1. Tổng quan hệ thống

| Thuộc tính            | Mô tả                                                                |
| --------------------- | -------------------------------------------------------------------- |
| Kiến trúc             | Modular Monolith trên Nx, dependency graph phải là DAG               |
| Quy mô workspace      | 19 Nx projects: 4 application projects và 15 libraries               |
| Runtime production    | NestJS: `api` và `worker`; integration edge: n8n qua stack riêng     |
| Runtime local/dev     | `api`, `worker`, `mock3pl`; n8n cho connector/notification workflows |
| Dữ liệu giao dịch     | PostgreSQL; thiết kế multi-tenant dùng Row-Level Security            |
| Queue/cache           | Redis; BullMQ là hàng đợi tác vụ bất đồng bộ theo kiến trúc mục tiêu |
| Log tích hợp          | MongoDB chỉ chứa audit trail và payload/log append-only              |
| Object storage        | S3-compatible storage; local dùng MinIO                              |
| Edge proxy            | Traefik cho API và n8n; không publish DB hoặc Mock 3PL               |
| Triển khai            | Docker Compose trên VPS, image GHCR dùng immutable digest            |
| Supply-chain security | Cosign, SBOM, provenance và Trivy                                    |

### Luồng runtime mục tiêu

```mermaid
flowchart LR
    Client[ERP / WMS / Admin / Partner] -->|HTTPS| Edge[Traefik]
    Edge --> API[API :3000]
    Channels[Google Sheets / connected channels] --> N8N[n8n Edge Connector]
    N8N -->|scoped public API| Edge

    API -->|transaction + outbox| Postgres[(PostgreSQL)]
    API -->|enqueue| Redis[(Redis / BullMQ)]
    Redis -->|consume| Worker[Worker]

    Worker --> Postgres
    Worker -->|carrier API| Carrier[3PL providers]
    Worker --> S3[(S3-compatible storage)]
    API --> Mongo[(MongoDB logs)]
    Worker --> Mongo
    Worker -. signed outbound events .-> N8N

    Worker -. local / dev .-> Mock3PL[Mock 3PL :3100]
```

PostgreSQL, Redis, MongoDB, S3, Traefik và n8n là các dịch vụ ngoài danh sách Nx applications.
n8n thuộc integration edge, không trở thành package sở hữu giao dịch nghiệp vụ và không thay đổi
Package Diagram. API không gọi 3PL trong request path;
`worker` là tiến trình duy nhất thực hiện lời gọi carrier và không mở HTTP server.

## 2. Thành phần runtime

| Project   | Vai trò theo kiến trúc                                                  | Môi trường | HTTP  |
| --------- | ----------------------------------------------------------------------- | ---------- | ----- |
| `api`     | REST API, validation, auth/RBAC, tenant context, transaction và enqueue | dev/prod   | 3000  |
| `worker`  | Xử lý job, allocation, rating, dispatch, tracking, reconciliation       | dev/prod   | Không |
| `mock3pl` | Giả lập carrier và fault injection                                      | dev        | 3100  |
| `api-e2e` | Test harness cho API                                                    | test/CI    | Không |

Danh sách trên là Nx projects; hai app NestJS production là `api + worker`. n8n có cấu hình
production riêng tại
[`infrastructure/docker/docker-compose.n8n.yml`](infrastructure/docker/docker-compose.n8n.yml)
và hướng dẫn trong [VPS runbook](docs/SETUP-PRODUCTION-VPS.md#4-start-long-lived-production-data-n8n-and-traefik).
`mock3pl` không phải production carrier service và không được Traefik publish ra Internet.

### n8n trong baseline ORCA

| Requirement | Công việc connector                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------- |
| UC-69       | Map Google Sheets order feed, submit API idempotently và ghi lại order reference/status.          |
| UC-70       | Publish authorized available stock ra connected channels từ outbound events, log acknowledgement. |
| UC-146      | Gửi báo cáo stock/performance theo seller, kỳ báo cáo và configured channel.                      |

Đây là baseline trong SRS, tách khỏi 11 UC optional AI. BR-46/NFR-15 yêu cầu scoped public APIs,
signed events và retry độc lập; core intake → handover phải chạy được khi n8n ngừng. Yêu cầu này
không có nghĩa hệ thống bỏ n8n. Mapping nguồn ở
[`docs/ORCA-SRS-TRACEABILITY.md`](docs/ORCA-SRS-TRACEABILITY.md). Cấu hình Compose có sẵn chưa là
bằng chứng workflow đã triển khai đầy đủ hoặc đang chạy trên môi trường thực tế.

## 3. Công nghệ sử dụng

| Nhóm                 | Công nghệ                                                         |
| -------------------- | ----------------------------------------------------------------- |
| Runtime              | Node.js 22, TypeScript 6                                          |
| Framework            | NestJS 11, Express adapter                                        |
| Monorepo/build       | Nx 23, tsdown                                                     |
| Validation/config    | class-validator, class-transformer, Joi                           |
| API localization     | nestjs-i18n; tiếng Việt và tiếng Anh                              |
| Logging/API docs     | Pino, nestjs-pino, OpenAPI/Swagger                                |
| Test/quality         | Jest 30, ESLint 9, Prettier 3, Husky, lint-staged                 |
| Local infrastructure | Docker Compose, PostgreSQL 15, Redis 7, MongoDB 6, MinIO, Mailpit |
| Production edge      | Traefik 3.7.1                                                     |
| CI/CD                | GitHub Actions, GHCR, Cosign, SBOM, provenance, Trivy, Zizmor     |

## 4. Cấu trúc repository

```text
orca_be/
├── apps/
│   ├── api/                  # HTTP composition root
│   ├── worker/               # Background composition root, không có HTTP server
│   ├── mock3pl/              # Carrier simulator cho local/dev
│   └── api-e2e/              # API end-to-end tests
├── packages/
│   ├── iam/                  # Tenant, user, RBAC, session, platform admin
│   ├── catalog/              # Warehouse, SKU, carrier, rate card, credential
│   ├── inventory/            # Multi-location stock, reservation, ledger
│   ├── rules/                # Rule engine, versioning, rollback, simulator
│   ├── rating/               # Chargeable weight và internal rating
│   ├── orders/               # Order ingestion, import, idempotency
│   ├── allocation/           # Warehouse selection, split order, COD allocation
│   ├── dispatch/             # 3PL dispatch, retry, circuit breaker, fallback
│   ├── tracking/             # Carrier webhook, normalized status, SLA
│   ├── fanout/               # Domain event delivery tới subscriber bên ngoài
│   ├── reconciliation/       # Carrier settlement và dispute
│   ├── uploads/              # Presigned upload, storage policy và rate limit
│   ├── platform/             # Dashboard, audit và integration log
│   ├── db/                   # Persistence, transaction, outbox và RLS foundation
│   └── shared/               # DTO, event, error, primitive và port dùng chung
├── infrastructure/
│   ├── docker/               # Local, data, production và Traefik Compose
│   ├── traefik/              # Dynamic router template
│   └── vps/                  # VPS bootstrap và environment templates
├── scripts/                  # Quality gate, deploy, rollback, backup, image verify
├── docs/                     # Convention, workflow và production runbook
└── .github/workflows/        # CI, build/sign và production deployment
```

### Nhóm package

| Nhóm                   | Package                                                |
| ---------------------- | ------------------------------------------------------ |
| Foundation             | `shared`, `db`                                         |
| Identity/master data   | `iam`, `catalog`                                       |
| Order planning         | `inventory`, `rules`, `rating`, `orders`, `allocation` |
| Fulfillment            | `dispatch`, `tracking`                                 |
| Integration/operations | `fanout`, `reconciliation`, `uploads`, `platform`      |

### Ranh giới kiến trúc

- `apps/*` chỉ là composition root: bootstrap, transport, module wiring và runtime config.
- Nghiệp vụ nằm trong `packages/*`; app không được import app khác.
- Mỗi package chỉ public API qua `src/index.ts`; import chéo bằng `@orca/<scope>`.
  Không dùng đường dẫn tương đối để né ranh giới package.
- `shared` là đáy DAG; không phụ thuộc ngược vào feature package.
- `db` sở hữu persistence primitive nhưng không chứa quyết định nghiệp vụ.
- Module giao tiếp qua public service/port hoặc domain event, không deep-import vào `src/lib` của
  package khác.
- `@nx/enforce-module-boundaries` trong `eslint.config.mjs` làm CI fail khi import sai chiều.

## 5. Quy ước code bắt buộc

Trước khi sửa code, phải đọc toàn bộ [`AGENTS.md`](AGENTS.md),
[`docs/CODE-CONVENTIONS.md`](docs/CODE-CONVENTIONS.md), README của project liên quan và code/test
lân cận. Không làm yếu TypeScript, ESLint, test hoặc CI để vượt quality gate.

### Tra cứu nhanh

| Khu vực           | Quy tắc cốt lõi                                                                        |
| ----------------- | -------------------------------------------------------------------------------------- |
| File/thư mục      | `kebab-case`                                                                           |
| Class/type/enum   | `PascalCase`                                                                           |
| Biến/hàm/property | `camelCase`                                                                            |
| Hằng số bất biến  | `UPPER_SNAKE_CASE`                                                                     |
| Boolean           | Bắt đầu bằng `is`, `has`, `can`, `should` hoặc `contains`                              |
| Đơn vị            | Ghi trong tên: `weightG`, `durationMs`, `amountMinor`, `expiresAt`                     |
| TypeScript        | Strict; production không dùng `any`, `@ts-ignore` hoặc floating Promise                |
| NestJS            | Controller mỏng; service/use case sở hữu orchestration; dependency qua DI              |
| API               | DTO ở boundary; controller trả payload thuần, không tự bọc response envelope           |
| Error             | Typed error với code ổn định dạng `<DOMAIN>.<REASON>`                                  |
| Multi-tenancy     | Tenant lấy từ identity đã xác thực; query, cache key, job và event mang tenant context |
| Database          | Không `db push` ở production; migration theo expand/contract                           |
| Queue/webhook     | At-least-once nên consumer/mutation phải idempotent                                    |
| Security          | Không commit secret; không log token, credential hoặc PII chưa mask                    |
| Test              | Bao phủ happy path, boundary, expected error và side effect quan trọng                 |

### Hợp đồng phản hồi API

Mọi JSON endpoint dùng một envelope thống nhất:

```text
Success: { success: true,  data,  meta: { timestamp, path, requestId } }
Error:   { success: false, error: { code, message, statusCode, details? }, meta }
```

`TransformInterceptor` chỉ dựng success envelope; `HttpExceptionFilter` chỉ dựng error envelope.
Controller, service và adapter không tự trả `{ success: ... }`. Xem contract, HTTP mapping và ví
dụ đầy đủ tại [Code Conventions §7](docs/CODE-CONVENTIONS.md#7-api-contract).

### Ngôn ngữ thông báo lỗi

API dịch `error.message` theo thứ tự ưu tiên `?lang` → header `x-lang` → cookie `lang` →
`Accept-Language`; mặc định là tiếng Việt. Hiện hỗ trợ `vi` và `en`. `error.code` không được dịch
và vẫn là contract ổn định để client phân nhánh. Client xử lý lỗi theo `error.code`;
`error.message` chỉ phục vụ hiển thị theo ngôn ngữ request.

```bash
curl -H "x-lang: en" http://localhost:3000/api/not-found
curl -H "Accept-Language: vi" http://localhost:3000/api/not-found
```

Service khai `messageKey`/`messageArgs` trong `ApplicationError`; DTO dùng `i18nMessage(...)` cho
message của `class-validator`. Việc dịch chỉ diễn ra trong HTTP exception filter, nên domain và
worker không phụ thuộc request context. Catalog nằm tại
`apps/api/src/app/common/i18n/translations/{vi,en}.json`.

### Tiêu chí hoàn tất tối thiểu

- Thay đổi đúng phạm vi và giữ nguyên Nx/tenant/security boundaries.
- Hành vi mới hoặc bug fix có scenario test phù hợp.
- API/event/schema/environment/deployment docs được cập nhật khi bị ảnh hưởng.
- Không có secret, PII, dead code, skipped test hoặc quality rule bị làm yếu.
- `npm run check:local` và `git diff --check` đều xanh.

## 6. Chạy local

### Yêu cầu

- Node.js 22 LTS và npm 10. Kiểm tra bằng `node --version`; kết quả phải bắt đầu bằng `v22.`.
- Docker Desktop trên Windows/macOS, hoặc Docker Engine cùng Docker Compose plugin trên Linux.
- Git. Trên Windows, cài Git for Windows nếu muốn chạy các quality script viết bằng Bash.

Repository dùng LF thống nhất trên Windows, macOS và Linux. Quy tắc này được khóa đồng thời trong
`.gitattributes`, `.editorconfig`, cấu hình VS Code và Prettier; không tắt hoặc bỏ qua format check
theo hệ điều hành.

### Khởi tạo lần đầu

Các lệnh npm và Docker bên dưới giống nhau trên macOS Terminal và Windows PowerShell:

```bash
npm ci
npm run db:generate
```

`db:generate` là bước bắt buộc sau khi clone repository hoặc cài lại `node_modules`. Prisma schema
nằm tại `packages/db/prisma/schema.prisma`, còn Prisma Client được sinh cục bộ theo hệ điều hành
và không được commit vào Git. Nếu bỏ qua bước này, TypeScript có thể báo lỗi như
`Parameter 'transaction' implicitly has an 'any' type` khi build package `db`.
Sau mỗi thay đổi schema, chạy lại `npm run db:generate` để client khớp schema trước khi build.

Nếu bản clone Windows được tạo trước khi repository có quy tắc LF, lưu hoặc commit thay đổi đang
làm rồi chạy một lần:

```powershell
git pull
git config --local core.autocrlf false
npm run format
npm run format:check
```

`npm run format` sẽ sửa toàn bộ file được Prettier quản lý về cùng format thay vì bỏ qua lỗi.

Nếu API/worker báo `Prisma Client could not locate the Query Engine` trên Windows hoặc macOS,
hãy dừng tiến trình watch, cập nhật code rồi chạy bằng Node 22/npm 10:

```bash
npm ci
npm run db:generate
npm exec nx -- reset
npm exec nx -- run-many -t runtime-check --projects=api,worker --skip-nx-cache
npm exec nx -- serve api
```

API và worker giữ `@prisma/client` ngoài bundle để Node tìm generated client và native engine
trong `node_modules`. Không copy `node_modules` hoặc engine giữa Windows, macOS và Linux.
`runtime-check` build app, kiểm tra Prisma còn là dependency runtime và thử nạp engine bằng kết
nối tới cổng loopback đóng; chỉ chấp nhận lỗi database-unreachable `P1001`, không chấp nhận lỗi
thiếu engine. Kiểm tra này không dùng `.env` hay truy cập database của ứng dụng.

Trong **bản clone mới**, tạo `.env` trước khi chạy Docker hay migration. Lệnh Node.js
sau dùng được trong Terminal và PowerShell. Nó sinh khóa ngẫu nhiên độc lập cho JWT access,
JWT refresh, reset mật khẩu, mã hóa thông tin hãng và MinIO. Chỉ cần chạy một lần:

```bash
node -e "const fs = require('node:fs'); const crypto = require('node:crypto'); const template = fs.readFileSync('.env.example', 'utf8'); const local = template.replace(/^([A-Z0-9_]+)=@LOCAL_RANDOM_HEX_32@/gm, (_, key) => key + '=' + crypto.randomBytes(32).toString('hex')); fs.writeFileSync('.env', local, { flag: 'wx', mode: 0o600 });"
```

Nếu thấy `EEXIST`, thư mục đã có `.env` và lệnh giữ nguyên file đó. Khi cần quay bằng cấu hình
sạch, thực hiện bước này trong một bản clone mới. Prisma dùng `.env` khi chạy migration trực
tiếp. Mẫu đặt cả ba URL PostgreSQL về `localhost:5432/orca` với role riêng cho migration, API
và worker. MongoDB, Redis, SMTP và MinIO cũng dùng dịch vụ local. Giao diện web dùng origin
`http://localhost:2324`. Giữ file vừa tạo để các lần chạy sau dùng lại cùng bộ khóa.

Từ thư mục gốc repo, khởi động các dịch vụ và tạo bucket lưu tệp:

```bash
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml up -d --wait postgres redis mongo minio mailpit
docker compose --env-file .env -f infrastructure/docker/docker-compose.yml run --rm minio-init
```

Khởi tạo bảng và role ứng dụng trước lần chạy API đầu tiên. Với cấu hình local mặc định trong
`.env.example`, các lệnh sau dùng được trên cả macOS và Windows PowerShell:

```bash
npm exec prisma -- migrate deploy --schema packages/db/prisma/schema.prisma
docker compose -f infrastructure/docker/docker-compose.yml cp scripts/sql/00-rls-bootstrap.sql postgres:/tmp/orca-rls-bootstrap.sql
docker compose -f infrastructure/docker/docker-compose.yml exec -T postgres psql -v ON_ERROR_STOP=1 -U orca -d orca -f /tmp/orca-rls-bootstrap.sql
```

Migration dùng `DIRECT_DATABASE_URL` của database owner; API dùng `DATABASE_URL` của role
`app_user` để RLS có hiệu lực. Docker chỉ tự tạo owner `orca`; role `app_user` và quyền RLS
được tạo bởi bước bootstrap ở trên. Thiếu bước này sẽ gây `P1000` dù PostgreSQL đã healthy.
Script bootstrap dùng tài khoản/mật khẩu local mẫu, không dùng nguyên trạng cho production.
Nếu `app_user` đã tồn tại, script giữ nguyên mật khẩu; cần đảm bảo `DATABASE_URL` khớp với role
hiện có. Thay `.env` không tự đổi mật khẩu trong volume PostgreSQL đã khởi tạo.

Role `orca_worker_app` do migration tạo ở dạng `NOLOGIN` và bootstrap không đặt lại mật khẩu.
Tiến trình worker bắt buộc có `WORKER_DATABASE_URL`; với local dev, đặt mật khẩu khớp `.env.example`:

```bash
docker compose -f infrastructure/docker/docker-compose.yml exec -T postgres psql -v ON_ERROR_STOP=1 -U orca -d orca -c "ALTER ROLE orca_worker_app WITH LOGIN PASSWORD 'change_me_local_only';"
```

Khởi tạo 7 tài khoản test theo 7 role ORCA (idempotent, mật khẩu chung `Demo@123456`):

```bash
docker compose -f infrastructure/docker/docker-compose.yml cp scripts/sql/14-orca-role-accounts.sql postgres:/tmp/14-orca-role-accounts.sql
docker compose -f infrastructure/docker/docker-compose.yml exec -T postgres psql -v ON_ERROR_STOP=1 -U orca -d orca -f /tmp/14-orca-role-accounts.sql
```

Bảng tài khoản mẫu phục vụ dev & test local:

| Email                  | Password      | Scope    | Role                                    | Ghi chú                                                                                   |
| :--------------------- | :------------ | :------- | :-------------------------------------- | :---------------------------------------------------------------------------------------- |
| `owner@orca.test`      | `Demo@123456` | TENANT   | `SELLER_OWNER`                          | Chủ workspace `orca-demo`, toàn quyền seller                                              |
| `staff@orca.test`      | `Demo@123456` | TENANT   | `SELLER_STAFF`                          | Nhân viên workspace `orca-demo` (đọc tồn kho/đơn, ASN)                                    |
| `admin@orca.test`      | `Demo@123456` | PLATFORM | `ORCA_ADMIN`                            | Quản trị viên nền tảng ORCA                                                               |
| `ops@orca.test`        | `Demo@123456` | PLATFORM | `OPS_DISPATCHER`                        | Điều phối vận hành (gán kho DEMO-RSV-HN)                                                  |
| `manager@orca.test`    | `Demo@123456` | PLATFORM | `WAREHOUSE_MANAGER`                     | Quản lý kho (gán kho DEMO-RSV-HN)                                                         |
| `whstaff@orca.test`    | `Demo@123456` | PLATFORM | `WAREHOUSE_STAFF`                       | Nhân viên kho (gán kho DEMO-RSV-HN)                                                       |
| `kho@orca.test`        | `Demo@123456` | PLATFORM | `WAREHOUSE_MANAGER` + `WAREHOUSE_STAFF` | Một người làm trọn xuất kho: tự giao đợt soạn, lấy hàng, đóng gói, bàn giao (DEMO-RSV-HN) |
| `accountant@orca.test` | `Demo@123456` | PLATFORM | `ORCA_ACCOUNTANT`                       | Kế toán nền tảng ORCA                                                                     |

Chạy backend ở chế độ phát triển. Lệnh sau khởi động cả API và worker. Giữ Terminal này mở
trong khi dùng frontend để các tác vụ nền tiếp tục xử lý:

```bash
npm run dev
```

API chạy tại `http://localhost:3000/api`, health check tại
`http://localhost:3000/api/health`, Swagger UI tại `http://localhost:3000/docs` khi
`SWAGGER_ENABLED=true`.

Kiểm tra health trên macOS/Linux:

```bash
curl http://localhost:3000/api/health
```

Kiểm tra health trên Windows PowerShell:

```powershell
Invoke-RestMethod http://localhost:3000/api/health
```

Nếu chế độ watch báo `EMFILE: too many open files, watch`, dùng chế độ không watch sau đây. Khi
sửa source, chạy lại hai lệnh để rebuild và restart API:

```bash
npm exec nx -- build api
node dist/apps/api/main.cjs
```

Khi muốn theo dõi log riêng của từng tiến trình, có thể chạy `npm exec nx -- serve api` và
`npm exec nx -- serve worker` ở hai Terminal thay cho `npm run dev`. Để mô phỏng hãng vận chuyển,
mở thêm một Terminal và chạy:

```bash
npm exec nx -- serve mock3pl
```

Để dừng hạ tầng nhưng giữ lại dữ liệu trong volume:

```bash
docker compose -f infrastructure/docker/docker-compose.yml down
```

### Docker Compose profiles

| Lệnh                                                                                     | Thành phần                                 |
| ---------------------------------------------------------------------------------------- | ------------------------------------------ |
| `docker compose -f infrastructure/docker/docker-compose.yml up -d`                       | PostgreSQL, Redis, MongoDB, MinIO, Mailpit |
| `docker compose -f infrastructure/docker/docker-compose.yml --profile app up -d --build` | Hạ tầng + API + worker + mock3pl           |
| `docker compose -f infrastructure/docker/docker-compose.yml --profile demo up -d`        | Hạ tầng + n8n                              |
| `docker compose -f infrastructure/docker/docker-compose.yml --profile all up -d --build` | Toàn bộ local stack                        |

Không commit `.env`. Khi thêm hoặc đổi biến môi trường, cập nhật `.env.example` và environment
template liên quan trong cùng PR.

### Quality gate local

Trên macOS/Linux hoặc Git Bash trên Windows:

```bash
npm run check:local
git diff --check
```

Hook commit/push và `check:local` mặc định dùng chế độ ít RAM, kể cả khi commit từ IDE:
Nx chạy một tác vụ mỗi lần (`CHECK_LOCAL_PARALLEL=1`), Jest dùng một worker
(`CHECK_LOCAL_JEST_WORKERS=1`), và `ORCA_LOW_MEMORY=1` bật chia nhỏ lint-staged cùng
ngưỡng tái tạo worker Jest sau test khi bộ nhớ vượt 512 MB. Ngưỡng này không phải giới hạn
cứng cho tổng RAM. Toàn bộ lint, typecheck, test, build và runtime-check vẫn được giữ.

Máy dư RAM có thể tăng `CHECK_LOCAL_PARALLEL` (1–3) và `CHECK_LOCAL_JEST_WORKERS`
(số nguyên dương). `ORCA_LOW_MEMORY=0` tắt chia nhỏ lint-staged và ngưỡng tái tạo worker;
hai giới hạn concurrency vẫn cần override riêng. Các biến này được đọc từ môi trường
tiến trình, không tự nạp từ `.env`. Các lệnh `npm run lint|test|build` chạy riêng bên dưới
không đi qua cấu hình mặc định của `check:local`.

`check:local` hiện dùng Bash. Nếu chỉ dùng Windows PowerShell, chạy các bước đa nền tảng tương
đương sau:

```powershell
npm run format:check
npm run lint
npm run test
npm run build
npm exec nx -- run-many -t runtime-check
git diff --check
```

## 7. Lệnh thường dùng

| Lệnh                                         | Mục đích                             |
| -------------------------------------------- | ------------------------------------ |
| `npm exec nx -- show projects`               | Liệt kê Nx projects                  |
| `npm exec nx -- graph`                       | Xem dependency graph                 |
| `npm exec nx -- serve api`                   | Chạy API ở chế độ watch              |
| `npm run dev`                                | Chạy API và worker song song         |
| `npm exec nx -- serve worker`                | Chạy worker                          |
| `npm exec nx -- serve mock3pl`               | Chạy carrier simulator               |
| `npm exec nx -- affected -t lint test build` | Kiểm tra project bị ảnh hưởng        |
| `npm exec nx -- run-many -t lint test build` | Kiểm tra toàn workspace              |
| `npm run db:generate`                        | Sinh Prisma Client từ schema         |
| `npm run format:check`                       | Kiểm tra Prettier                    |
| `npm run check:local`                        | Quality gate local; yêu cầu Bash     |
| `git diff --check`                           | Kiểm tra whitespace/error trong diff |

Nếu sửa shell, workflow hoặc Compose, chạy thêm các kiểm tra trong job `Shell · Compose` của
`.github/workflows/ci.yml`.

## 8. Quy trình phát triển

```text
feature/fix branch -> pull request -> main -> production
```

- Nhánh công việc tạo từ `main`, đặt theo `<type>/<ticket>-<slug>` hoặc `<type>/<slug>`.
- Commit và PR title dùng Conventional Commits: `type(scope): mô tả`.
- Không push trực tiếp vào `main`; không dùng `--no-verify`.
- Merge vào `main` kích hoạt quality gate, build artifact và deploy production.
- Chi tiết checkout an toàn, PR, hotfix và promotion nằm trong
  [`docs/DEVELOPMENT-WORKFLOW.md`](docs/DEVELOPMENT-WORKFLOW.md).

## 9. CI/CD và production

| Workflow                  | Trách nhiệm                                                             |
| ------------------------- | ----------------------------------------------------------------------- |
| `ci.yml`                  | Nx quality/E2E, dependency/security scan, workflow/shell/Compose checks |
| `reusable-docker.yml`     | Build `api`/`worker`/`migrator` bị ảnh hưởng, reuse digest và ký        |
| `cd.yml`                  | Full quality gate, chuẩn bị immutable artifact và deploy production     |
| `reusable-vps-deploy.yml` | Verify image, đồng bộ infra, backup, deploy và rollback                 |
| `bootstrap-vps.yml`       | Bootstrap `/srv/orca` và Docker networks                                |

Production có các đặc điểm bắt buộc:

- Chỉ chạy `api + worker`; `mock3pl` chỉ dùng ở local/dev và không publish lên GHCR bởi CD.
- Traefik dùng file provider, chỉ route production API và không mount Docker socket.
- PostgreSQL, Redis và MongoDB chạy trong data stack sống lâu hơn application deployment.
- Docker plan dùng Nx so với lần production xanh gần nhất; thiếu baseline/tag cũ thì build lại.
- Mọi artifact được deploy bằng immutable digest sau khi xác minh Cosign và SBOM.
- Backup PostgreSQL/MongoDB chạy trước migrator; migration chạy trước application replacement.
- Worker vẫn là background process; không thêm HTTP server chỉ để health check.

Runbook đầy đủ: [`docs/SETUP-PRODUCTION-VPS.md`](docs/SETUP-PRODUCTION-VPS.md). Cấu hình GitHub
Environments và artifact promotion: [`.github/workflows/README.md`](.github/workflows/README.md).

### Migration production

CI áp toàn bộ migration lên PostgreSQL sạch để phát hiện SQL lỗi. CD build/ký image `migrator`,
backup dữ liệu rồi chạy `prisma migrate deploy` đúng một lần trước khi thay `api`/`worker`. Không
chạy `db push` hoặc nhét migration vào entrypoint của application; migration phải tương thích ngược
với phiên bản app trước để rollback vẫn an toàn.

## 10. Tài liệu

| Tài liệu                                                       | Nội dung                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------- |
| [`docs/CODE-CONVENTIONS.md`](docs/CODE-CONVENTIONS.md)         | Nguồn sự thật về architecture, code, API, security và test        |
| [`docs/DEVELOPMENT-WORKFLOW.md`](docs/DEVELOPMENT-WORKFLOW.md) | Branch, commit, PR, production deployment và hotfix               |
| [`docs/SETUP-PRODUCTION-VPS.md`](docs/SETUP-PRODUCTION-VPS.md) | VPS, Traefik, data stack, backup, migration và deploy             |
| [`.github/workflows/README.md`](.github/workflows/README.md)   | CI/CD, GitHub Environments, secrets và artifact promotion         |
| [`db.md`](db.md)                                               | Data dictionary/thiết kế DB; không thay thế schema hoặc migration |
| `apps/*/README.md`, `packages/*/README.md`                     | Trách nhiệm, Nx tags và ranh giới của từng project                |

### Demo ORCA Sprint 3

Chạy `npm run demo:reset` để dựng DB demo dùng một lần riêng trên cổng 55432: 3 kho, 600 bin, 3 seller, 30 SKU, 60 lot. Lệnh có guard tên/label DB và container, không dùng DB/volume dự án. Kết nối API, tài khoản mẫu và phạm vi hai story SS-1103/SS-1109 xem [docs/ORCA-SPRINT3.md](docs/ORCA-SPRINT3.md); n8n smoke exports và cách import xem [infrastructure/n8n/README.md](infrastructure/n8n/README.md).
