# Quy trình phát triển nội bộ orca Backend

Tài liệu này là nguồn sự thật cho cách tạo nhánh, viết code, commit, mở PR và đưa thay đổi
từ `main` lên production. Nếu hướng dẫn ở nơi khác mâu thuẫn với file này, sửa tài liệu
trong cùng PR hoặc hỏi tech lead trước khi tiếp tục.

## 1. Các nhánh dài hạn

| Nhánh  | Mục đích                               | Deploy                      |
| ------ | -------------------------------------- | --------------------------- |
| `main` | Trunk tích hợp; mọi thay đổi đã review | Tự động deploy `production` |

Luật bắt buộc:

- Không push trực tiếp vào `main`.
- Nhánh công việc tạo từ `main`, tồn tại ngắn và được xoá sau khi merge.
- Branch protection phải buộc PR, review và toàn bộ CI check trước khi merge vào `main`.
- GitHub Environment `production` có thể bật required reviewer nếu cần cổng duyệt thủ công.

## 2. Quy tắc đặt tên nhánh

Cú pháp ưu tiên:

```text
<type>/<ticket>-<slug>
```

Nếu công việc không có ticket:

```text
<type>/<slug>
```

Type hợp lệ:

| Type       | Dùng khi                                        |
| ---------- | ----------------------------------------------- |
| `feat`     | Thêm hành vi hoặc khả năng mới                  |
| `fix`      | Sửa lỗi                                         |
| `hotfix`   | Lỗi production cần ưu tiên cao; vẫn phải qua PR |
| `refactor` | Đổi cấu trúc nhưng không đổi hành vi            |
| `perf`     | Tối ưu hiệu năng có số liệu hoặc lý do rõ ràng  |
| `test`     | Chỉ thêm/sửa test                               |
| `docs`     | Chỉ sửa tài liệu                                |
| `ci`       | Workflow, Docker, Husky hoặc automation         |
| `chore`    | Bảo trì không thuộc các nhóm trên               |

Quy tắc cho slug:

- Chỉ dùng chữ thường ASCII, số và dấu gạch ngang `-`.
- Ngắn, mô tả kết quả; không dùng tên người hoặc câu chung chung như `update`, `new-work`.
- Không dùng khoảng trắng, `_`, ký tự tiếng Việt có dấu hoặc dấu `/` thứ hai.
- Ticket viết hoa theo mã hệ thống quản lý công việc, ví dụ `SC-142`.

Ví dụ đúng:

```text
feat/SC-142-order-allocation
fix/SC-203-webhook-signature
ci/main-production-deploy
docs/development-workflow
```

Ví dụ không dùng:

```text
feature/new_feature
viet-fix
update-code
fix/api/webhook
```

## 3. Bắt đầu một công việc

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/SC-142-order-allocation
npm ci
```

Khi checkout nhánh của người khác, đọc mục **Checkout và tạo nhánh** trong README trước.
Với nhánh trong team, xem tab **Files changed** và đợi CI xanh trước khi chạy local. Với nhánh
chưa tin cậy, không chạy trên máy cá nhân. `npm ci --ignore-scripts` chỉ chặn lifecycle script
lúc cài đặt, không bảo vệ khỏi code độc hại trong test, linter hoặc build config.

Trước khi code:

1. Đọc toàn bộ `AGENTS.md` và `docs/CODE-CONVENTIONS.md`.
2. Đọc README của app/package sẽ sửa.
3. Kiểm tra dependency graph và ranh giới module liên quan.
4. Xác định thay đổi có ảnh hưởng schema, biến môi trường, API contract hoặc deploy không.
5. Chia PR nếu thay đổi gồm nhiều mục tiêu không phụ thuộc nhau.

## 4. Trong khi code

- Giữ controller mỏng; nghiệp vụ nằm trong service/domain phù hợp.
- Không import ngược chiều các Nx boundary đã khai trong `eslint.config.mjs`.
- Không commit `.env`, token, private key, dữ liệu thật hoặc log chứa thông tin nhạy cảm.
- Sửa Prisma schema phải kèm migration, generate client và mô tả tương thích ngược trong PR.
- Thay đổi hành vi phải có test. `passWithNoTests` chỉ hỗ trợ package scaffold chưa có test,
  không phải lý do bỏ test cho code mới.
- Thêm biến môi trường phải cập nhật `.env.example` và phần ảnh hưởng deploy trong PR.

## 5. Commit

Định dạng:

```text
type(scope): mô tả ngắn
```

Type được chấp nhận: `feat`, `fix`, `docs`, `perf`, `refactor`, `test`, `build`, `ci`,
`chore`, `revert`. Scope là tên app, package hoặc khu vực bị ảnh hưởng và có thể bỏ qua.

Ví dụ:

```text
feat(orders): add idempotent order ingestion
fix(dispatch): reject invalid carrier webhook signatures
ci: deploy main directly to production
docs: document branch naming convention
```

Mỗi commit nên có một mục đích và luôn build được. Không dùng `--no-verify`; Husky sẽ:

1. Format/lint file đã stage.
2. Chạy quality gate trước commit và trước push.
3. Chặn commit message sai Conventional Commits.

## 6. Kiểm tra trước PR

```bash
npm run check:local
git status
git diff --check
```

Nếu sửa workflow, shell hoặc Compose, chạy thêm kiểm tra tương ứng trong job
`Shell · Compose` của `.github/workflows/ci.yml`.

## 7. Pull request

1. Push nhánh và mở PR vào `main`.
2. Tiêu đề PR dùng cùng định dạng Conventional Commits.
3. Điền đủ template, đặc biệt phần database, biến môi trường và deploy.
4. PR phải nhỏ đủ để review; không trộn refactor diện rộng với tính năng nếu không bắt buộc.
5. Mọi CI check phải xanh và review comment phải được xử lý trước merge.
6. Với nhánh công việc ngắn hạn, dùng squash merge vào `main`, sau đó xoá nhánh công việc.

### Đồng bộ nhánh tích hợp `develop` đang tồn tại

PR đồng bộ `main` vào `develop` và PR đưa `develop` vào `main` phải dùng **Create a merge
commit**. Không squash hoặc rebase các PR giữa hai nhánh dài hạn này: cần giữ quan hệ
ancestor để lần đồng bộ sau nhận diện đúng những commit đã được tích hợp.

Nếu `main` có hotfix hoặc lần tích hợp trước đã bị squash, tạo nhánh đồng bộ từ
`develop`, merge `main` vào nhánh đó, đối chiếu và giải quyết conflict, rồi mở PR về
`develop`. Merge PR đồng bộ bằng merge commit trước khi hoàn tất PR `develop` vào
`main`. Giữ các sửa đổi riêng trên `main` và các tính năng mới trên `develop` khi giải
quyết conflict; không chọn một phía cho toàn bộ file khi chưa đối chiếu nội dung.

Các nhánh tính năng ngắn hạn vẫn có thể squash theo quy trình thông thường. `develop`
không tạo thêm môi trường deploy; đưa thay đổi vào `main` vẫn là thao tác phát hành
production.

## 8. Production deployment

Sau khi PR merge vào `main`:

1. Với PR nội bộ từ `develop` hoặc `release/*` vào `main`, CI chạy full quality gate, migration
   check và API E2E trước merge. `cd.yml` đối chiếu cây Git và hai parent của bản đã kiểm tra với
   merge commit. Nếu kết quả khớp, CD dùng lại kết quả CI. Các trường hợp còn lại chạy full gate.
2. Nx xác định artifact bị ảnh hưởng kể từ lần production xanh gần nhất. Artifact thay đổi được
   build, kiểm tra, quét và ký; artifact không đổi reuse đúng digest đã ký. Thiếu baseline/tag thì
   build lại.
3. Workflow xác minh đủ `api`, `worker`, `migrator`, chữ ký Cosign và SBOM theo immutable digest.
4. PostgreSQL/MongoDB được backup, sau đó migrator chạy `prisma migrate deploy` đúng một lần.
5. `api` và `worker` được deploy; nếu health check lỗi thì script khôi phục digest trước đó. Vì
   database migration không tự rollback, migration phải tương thích ngược theo expand/contract.

`mock3pl` chỉ được build bởi quality gate như một project dev; CD không publish hoặc deploy image
này. `workflow_dispatch` là đường force-rebuild nhưng release guard chỉ cho phép chạy từ `main`.

Smoke test image chạy trên CI với env giả trong `scripts/smoke-image.sh`, không đọc `.env`
trên VPS. API/worker phải nhận đủ biến theo schema production; DB tạm của migrator phải có
role `app_user` (NOLOGIN, NOSUPERUSER, NOBYPASSRLS) trước khi chạy migration lịch sử có GRANT.
Chạy `node --test scripts/smoke-image.test.mjs` để kiểm tra env và thứ tự khởi tạo này;
test dùng Docker giả lập, không thay thế smoke test image thật trong CD.

Vì không có staging runtime, thay đổi cần acceptance test phải được kiểm tra ở local/preview trước
khi merge. Không tắt branch protection hoặc quality gate để rút ngắn đường deploy production.

## 9. Hotfix

Hotfix vẫn phải đi qua PR và CI:

1. Tạo `hotfix/<ticket>-<slug>` từ `main`.
2. Sửa lỗi, test và mở PR vào `main`.
3. Sau khi review và CI xanh, merge để `main` tự deploy production.

Không push thẳng vào `main`, tắt workflow guard hoặc dùng `--no-verify` cho hotfix.

## 10. Checklist hoàn tất

- [ ] Tên nhánh và commit/PR title đúng quy ước.
- [ ] `npm run check:local` xanh.
- [ ] Test mới bao phủ hành vi thay đổi.
- [ ] Migration và `.env.example` được cập nhật nếu cần.
- [ ] Không có secret hoặc file cá nhân trong diff.
- [ ] CI và review xanh trước merge.
- [ ] Production deployment xanh hoặc đã xác nhận rollback hoạt động.
