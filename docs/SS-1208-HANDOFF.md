# SS-1208 — order-correction-tracking

Nhánh `feat/SS-1208-order-correction-tracking`. Base: develop.

Chỉ chứa phạm vi SS-1208. Mỗi task có commit và nhánh riêng; không dùng nhánh gộp Sprint 6 để giao code.

Kiểm tra: Git Bash chạy scripts/check-local.sh, Prisma generate khi đổi schema, node scripts/run-allocation-tests.mjs cho PostgreSQL/Redis disposable. Không chạy migrations vào DB thật. Kết quả từng nhánh và thứ tự merge tại outputs/sprint6-task-split của workspace.
