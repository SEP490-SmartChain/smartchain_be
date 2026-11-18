# Chạy CI trên máy local trước khi deploy production

## Mục tiêu và phạm vi

Phát hành code từ `develop` qua pull request vào `main`. Chạy format, lint, build, unit test,
migration, RLS, integration và API E2E trên máy local. Dùng chỉ thị `[skip ci]` trên commit
head của PR phát hành để GitHub không khởi động CI cho PR đó. Merge commit dùng thông điệp
thông thường để GitHub tự chạy CD.

## Contract Git và Docker

- Tag SSH đã ký `local-ci/<release head SHA>` trỏ tới commit release đã kiểm tra.
- Nội dung tag gồm `orca-local-ci-v1`, `base <SHA main>` và `tree <SHA cây merge>`, mỗi dòng
  một trường. Public signer được ghi trong repository. Private key chỉ dùng tại máy ký.
- CD xác minh chữ ký SSH và đối chiếu tag với chính cây Git và hai parent của merge commit.
  Thiếu bằng chứng hợp lệ hoặc chạy CD thủ công thì chạy full quality gate.
- Tách bước xác định `docker_apps` và `docker_base_sha` để CD luôn có kế hoạch build. Build
  chỉ chạy sau khi kế hoạch và cổng kiểm tra hợp lệ thành công. Luồng deploy vẫn xác minh
  image digest, chữ ký, SBOM, backup, migration và health check.
- Quyền read của GitHub Actions phục vụ checkout và truy vấn baseline CD. Không đổi API
  ứng dụng, schema, dữ liệu hoặc credential trên GitHub.

## File, kiểm thử và rollback

- `.github/workflows/cd.yml`, `reusable-node-ci.yml`, `local-release-signers` và
  `scripts/verify-release-ci.mjs` định nghĩa workflow và xác minh tag.
- `scripts/verify-release-ci.test.mjs` kiểm tra khớp tree, head, base và lỗi chữ ký.
- `packages/db/prisma/tests/run-context-postgres.sh` và `scripts/run-api-e2e.sh` chạy các bài
  kiểm tra dữ liệu trên DB và Redis dùng một lần với địa chỉ loopback.
- `.github/workflows/README.md` và `docs/DEVELOPMENT-WORKFLOW.md` ghi cách vận hành.
- Chạy test script, kiểm tra cú pháp workflow và shell, chạy quality gate local và disposable
  DB checks. Đối chiếu lại base và tree trước khi ký và trước khi merge. Sau merge, kiểm tra
  CD ghi nhận tag, bỏ job Node và đi tiếp tới deploy.
- Có thể chạy CD thủ công từ `main` để dùng lại toàn bộ quality gate. Thiếu hoặc sai bằng
  chứng sẽ dùng luồng đầy đủ. GitHub vẫn áp dụng review và required checks nếu repo cấu hình.

[Tài liệu GitHub về skip workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs)
