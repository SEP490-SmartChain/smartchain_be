# SmartChain

Nền tảng điều phối kho vận và quản trị quy tắc động — Logistics Orchestrator SaaS.
Monorepo Nx, kiến trúc Modular Monolith, hàng đợi BullMQ.

> Repo này bắt nguồn từ `nrwl/nestjs-template`. Trước khi commit đầu tiên, nhớ
> trỏ lại remote: `git remote set-url origin <repo-cua-nhom>`.

---

## Bắt đầu

```bash
# 1. Sinh 4 app + 14 lib
bash scripts/scaffold.sh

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

```
apps/
  api/          HTTP. Chỉ validate, ghi DB, đẩy job. KHÔNG gọi ra ngoài mạng
  worker/       BullMQ consumer. Nơi DUY NHẤT được gọi API 3PL
  web/          React + Vite + Tailwind + Zustand
  mock3pl/      Giả lập GHTK/GHN/VTP có fault injection
packages/
  shared/       DTO, enum, domain event, error
  db/           Prisma schema + client
  iam/ catalog/ inventory/ rules/ rating/ orders/
  allocation/ dispatch/ tracking/ fanout/
  reconciliation/ platform/
```

`api` và `worker` dùng chung toàn bộ `packages/` — đó là lý do chọn monorepo.
Hai tiến trình, một codebase, không đồng bộ tay.

---

## Ranh giới module

`eslint.config.mjs` khai báo `depConstraints` cho từng lib. Đồ thị phụ thuộc phải
là DAG, và ESLint fail build nếu import sai chiều.

Kiểm chứng trong 30 giây — thêm vào `packages/iam/src/lib/iam.ts`:

```ts
import { DispatchService } from '@smartchain/dispatch';
```

rồi `npx nx lint iam`. **Phải** báo lỗi. Nếu không, kiểm tra xem còn sót luật
catch-all `{ sourceTag: '*', onlyDependOnLibsWithTags: ['*'] }` không — chính nó
vô hiệu hoá mọi ràng buộc phía trên.

Đây là câu trả lời cho *"Modular Monolith thì khác gì monolith thường?"*

---

## Lệnh hay dùng

| Lệnh | Việc |
|---|---|
| `npx nx graph` | Xem đồ thị phụ thuộc |
| `npx nx serve api` | Chạy API ở chế độ watch |
| `npx nx serve worker` | Chạy worker |
| `npx nx affected -t lint test build` | Chỉ chạy trên phần thay đổi |
| `npx nx run-many -t test` | Test toàn bộ |
| `docker compose --profile app up -d` | + api, worker, mock3pl |
| `docker compose --profile demo up -d` | + n8n (control plane) |

---

## CI/CD

| Workflow | Kích hoạt | Việc |
|---|---|---|
| `ci.yml` | PR, push nhánh non-main | Quality gate (affected) + dependency review + Trivy fs |
| `cd.yml` | push `main` | Quality gate (toàn bộ) → build 3 image → deploy EC2 → verify health |
| `reusable-node-ci.yml` | `workflow_call` | Lint, typecheck, test, build. Có Postgres + Redis service |
| `reusable-docker.yml` | `workflow_call` | Build + push GHCR + SBOM + smoke test + Trivy image |

**Secrets cần khai** ở `Settings → Environments → production`:
`EC2_HOST`, `EC2_USER`, `EC2_SSH_KEY`, `GHCR_PAT` (scope `read:packages`), `HEALTH_URL`.

**Đã cắt có chủ đích** so với template CI/CD gốc: reproducible build verification,
multi-arch arm64, cosign signing, release-please, matrix Node 22/24, staging riêng.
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

- [ ] `npx nx graph` hiện đủ 4 app + 14 lib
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
