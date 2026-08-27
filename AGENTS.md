# Bắt buộc đọc trước khi làm việc

Mọi AI agent và người đóng góp **BẮT BUỘC đọc toàn bộ**
[`docs/CODE-CONVENTIONS.md`](docs/CODE-CONVENTIONS.md) trước khi phân tích, sinh, sửa, refactor
hoặc review code trong repository này. Đây là cổng bắt buộc, không phải tài liệu tham khảo tùy
chọn.

- Không được bắt đầu sửa code sau khi chỉ đọc `AGENTS.md`; phải đọc hết file convention.
- Sau khi đọc, phải tuân thủ cả workflow dành cho AI ở mục 1 và Definition of Done của tài liệu.
- Nếu không đọc được file, phải dừng việc sửa code và báo người dùng.
- Nếu tạo `AGENTS.md` con, file con được bổ sung quy tắc theo phạm vi nhưng không được làm yếu hoặc
  bỏ qua convention gốc.

<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

# General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax

<!-- nx configuration end-->

## Quality gate trước commit và push

- Commit và tiêu đề PR phải theo `type(scope): mô tả`. Type hợp lệ: `feat`, `fix`,
  `docs`, `perf`, `refactor`, `test`, `build`, `ci`, `chore`, `revert`.
- Trước khi commit, chạy `npm run check:local` và sửa cho tới khi lệnh xanh.
- Không dùng `--no-verify` hoặc tắt Husky để né quality gate.
- Nếu sửa workflow, shell hoặc Compose, chạy thêm các kiểm tra tương ứng trong job
  `Shell · Compose` của `.github/workflows/ci.yml`.
