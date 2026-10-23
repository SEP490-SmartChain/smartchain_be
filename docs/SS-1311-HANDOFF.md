# SS-1311 — whole-order-cancellation

Nhánh `feat/SS-1311-whole-order-cancellation`. Base: feat/SS-1193-packing-handover; diff riêng của task lấy với nhánh nền.

Chỉ chứa phạm vi SS-1311. Mỗi task có commit và nhánh riêng; không dùng nhánh gộp Sprint 6 để giao code.

Kiểm tra: Git Bash chạy scripts/check-local.sh, Prisma generate khi đổi schema, node scripts/run-allocation-tests.mjs cho PostgreSQL/Redis disposable. Không chạy migrations vào DB thật. Kết quả từng nhánh và thứ tự merge tại outputs/sprint6-task-split của workspace.
