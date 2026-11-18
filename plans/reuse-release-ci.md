# Dùng lại kết quả CI trước khi deploy production

## Mục tiêu và phạm vi

Chạy bộ kiểm tra release một lần trước merge. Sau khi merge vào `main`, CD xác minh kết quả
trên nội dung vừa merge rồi chuyển sang bước chuẩn bị Docker image. `npm run check:local`
chạy trước khi push để phản hồi nhanh. GitHub Actions xác nhận thêm migration, RLS,
integration và API E2E trên PostgreSQL dùng một lần.

Áp dụng cho PR nội bộ từ `develop` hoặc `release/*` vào `main`. Các PR còn lại tiếp tục
chạy Nx theo phần ảnh hưởng. Phát hành `develop` bằng merge commit để giữ lịch sử.

## Workflow và dữ liệu kiểm tra

1. `ci.yml` chạy reusable Node CI với `affected-only: false` cho PR release. Sau khi job
   `quality` thành công, job đọc thông tin Git là `Release quality passed (<candidate SHA>)`.
   SHA là `github.sha` của candidate merge do GitHub tạo. Job chỉ dùng metadata của GitHub.
2. Khi có push vào `main`, CD tìm PR nội bộ đã merge bằng API GitHub. PR phải trỏ tới merge
   commit hiện tại và có hai parent khớp với `main` trước push và head đã được review.
   CD tra run `ci.yml` theo head của PR, chỉ dùng run mới nhất đã thành công và job xác nhận
   của chính attempt đó. Git Database API cung cấp SHA cây và hai parent của candidate.
   CD so khớp cây và parent với commit vừa merge. Mọi trường hợp thiếu dữ liệu, API lỗi,
   kiểm tra không thành công hoặc chạy thủ công đều chạy full `Quality gate` như hiện tại.
3. Tách Docker plan thành job nhẹ, nhận Git SHA vừa merge và baseline production thành công
   gần nhất. Job trả `docker_apps` và `docker_base_sha` theo contract hiện có. Build bắt buộc
   có Docker plan thành công và một trong hai kết quả kiểm tra hợp lệ. Kiểm tra chữ ký,
   SBOM, backup, migration và health check production tiếp tục nằm trong workflow deploy.

GitHub Actions dùng quyền đọc `contents`, `actions` và `pull-requests` theo job. Không cần
API ứng dụng, dữ liệu production, schema, secret hoặc dependency mới.

## File và người phụ trách

- `.github/workflows/ci.yml`, `.github/workflows/cd.yml`, `.github/workflows/reusable-node-ci.yml`
  và `scripts/verify-release-ci.mjs` thuộc phạm vi tích hợp của Codex.
- `scripts/verify-release-ci.test.mjs` kiểm tra các điều kiện dùng lại CI.
- `.github/workflows/README.md` và `docs/DEVELOPMENT-WORKFLOW.md` mô tả luồng release và phục hồi.

## Xác minh và rollback

- Chạy Node regression tests cho candidate khớp, sai tree hoặc parent, sai PR hoặc repo,
  CI chưa xanh, attempt khác và API lỗi. Kiểm tra cả matrix điều kiện build của CD.
- Chạy kiểm tra workflow, `npm run check:local` và `git diff --check`. Codex reviewer đọc
  diff trước khi push. CI thật trên PR phải xanh trước khi merge.
- Trên Actions, xác nhận CD bỏ Node khi CI trước merge hợp lệ, chạy Docker plan rồi deploy.
  Thiếu bằng chứng chỉ làm release chậm hơn vì chạy lại full gate. Có thể revert thay đổi
  workflow hoặc chạy thủ công từ `main` để dùng luồng kiểm tra và build đầy đủ.

Tài liệu GitHub về [candidate merge trên pull request](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)
và [workflow runs](https://docs.github.com/en/rest/actions/workflow-runs).
