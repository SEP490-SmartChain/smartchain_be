# Quy trình phát triển nội bộ SmartChain Backend

Tài liệu này là nguồn sự thật cho cách tạo nhánh, viết code, commit, mở PR và đưa thay đổi
qua staging lên production. Nếu hướng dẫn ở nơi khác mâu thuẫn với file này, sửa tài liệu
trong cùng PR hoặc hỏi tech lead trước khi tiếp tục.

## 1. Các nhánh dài hạn

| Nhánh  | Mục đích                               | Deploy                      |
| ------ | -------------------------------------- | --------------------------- |
| `main` | Trunk tích hợp; mọi thay đổi đã review | Tự động deploy `staging`    |
| `prod` | Đúng commit đang/chuẩn bị chạy thật    | Tự động deploy `production` |

Luật bắt buộc:

- Không push trực tiếp vào `main` hoặc `prod`.
- Nhánh công việc tạo từ `main`, tồn tại ngắn và được xoá sau khi merge.
- `prod` chỉ được fast-forward tới một commit đã có trong `main` và đã deploy staging xanh.
- Không squash, rebase hoặc tạo merge commit khi promote `main` sang `prod`, vì production
  workflow kiểm tra chính xác SHA đã chạy trên staging.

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

| Type       | Dùng khi                                             |
| ---------- | ---------------------------------------------------- |
| `feat`     | Thêm hành vi hoặc khả năng mới                       |
| `fix`      | Sửa lỗi                                              |
| `hotfix`   | Lỗi production cần ưu tiên cao; vẫn phải qua staging |
| `refactor` | Đổi cấu trúc nhưng không đổi hành vi                 |
| `perf`     | Tối ưu hiệu năng có số liệu hoặc lý do rõ ràng       |
| `test`     | Chỉ thêm/sửa test                                    |
| `docs`     | Chỉ sửa tài liệu                                     |
| `ci`       | Workflow, Docker, Husky hoặc automation              |
| `chore`    | Bảo trì không thuộc các nhóm trên                    |

Quy tắc cho slug:

- Chỉ dùng chữ thường ASCII, số và dấu gạch ngang `-`.
- Ngắn, mô tả kết quả; không dùng tên người hoặc câu chung chung như `update`, `new-work`.
- Không dùng khoảng trắng, `_`, ký tự tiếng Việt có dấu hoặc dấu `/` thứ hai.
- Ticket viết hoa theo mã hệ thống quản lý công việc, ví dụ `SC-142`.

Ví dụ đúng:

```text
feat/SC-142-order-allocation
fix/SC-203-webhook-signature
ci/staging-production-promotion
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
ci: add staging to production promotion gate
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
2. Tiêu đề PR dùng cùng định dạng Conventional Commits vì squash merge sẽ dùng tiêu đề này.
3. Điền đủ template, đặc biệt phần database, biến môi trường và deploy.
4. PR phải nhỏ đủ để review; không trộn refactor diện rộng với tính năng nếu không bắt buộc.
5. Mọi CI check phải xanh và review comment phải được xử lý trước merge.
6. Dùng squash merge vào `main`, sau đó xoá nhánh công việc.

Không mở PR tính năng trực tiếp vào `prod`.

## 8. Staging và production

Sau khi PR merge vào `main`:

1. `cd.yml` chạy full quality gate.
2. Ba image `api`, `worker`, `mock3pl` được build, ký và tham chiếu bằng immutable digest.
3. Cùng artifact đó được deploy vào GitHub Environment `staging`.
4. Team kiểm tra health check và acceptance criteria trên staging.

Khi commit đã được chấp nhận, promote đúng SHA sang `prod`:

```bash
git fetch origin main prod
git switch prod
git merge --ff-only <sha-da-xac-nhan-tren-staging>
git push origin prod
```

Không bấm squash/merge PR `main → prod`. Các cách đó có thể tạo SHA mới chưa từng chạy trên
staging và `cd-production.yml` sẽ chủ động từ chối deploy.

Production workflow xác minh ba điều trước khi SSH vào VPS:

- SHA của `prod` là tổ tiên/có trong `main`.
- `cd.yml` đã deploy staging thành công cho đúng SHA đó.
- Đủ ba image immutable, chữ ký và SBOM trên GHCR. Production chỉ chạy `api + worker`;
  `mock3pl` là bằng chứng staging/dev, không phải production service.

## 9. Hotfix

Hotfix không được bỏ qua staging:

1. Tạo `hotfix/<ticket>-<slug>` từ commit production cần sửa.
2. Sửa lỗi, test và mở PR vào `main`.
3. Đợi `main` deploy staging và kiểm tra lỗi đã hết.
4. Fast-forward `prod` tới đúng SHA staging xanh theo mục 8.

Nếu `main` đang chứa thay đổi chưa sẵn sàng production, dừng lại và trao đổi tech lead;
không tự cherry-pick thẳng vào `prod`, tắt workflow guard hoặc dùng `--no-verify`.

## 10. Checklist hoàn tất

- [ ] Tên nhánh và commit/PR title đúng quy ước.
- [ ] `npm run check:local` xanh.
- [ ] Test mới bao phủ hành vi thay đổi.
- [ ] Migration và `.env.example` được cập nhật nếu cần.
- [ ] Không có secret hoặc file cá nhân trong diff.
- [ ] CI và review xanh trước merge.
- [ ] Staging đã xác nhận trước khi fast-forward `prod`.
