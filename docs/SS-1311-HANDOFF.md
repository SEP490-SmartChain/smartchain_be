# SS-1311 — whole-order-cancellation

Nhánh `feat/SS-1311-whole-order-cancellation`. Base: feat/SS-1193-packing-handover; diff riêng của task lấy với nhánh nền.

Chỉ chứa phạm vi SS-1311. Mỗi task có commit và nhánh riêng; không dùng nhánh gộp Sprint 6 để giao code.

Kiểm tra: Git Bash chạy scripts/check-local.sh, Prisma generate khi đổi schema, node scripts/run-allocation-tests.mjs cho PostgreSQL/Redis disposable. Không chạy migrations vào DB thật. Kết quả từng nhánh và thứ tự merge tại outputs/sprint6-task-split của workspace.

Sau self-review: migration bổ sung `20261024090000_cancellation_manifest_recovery` gỡ đúng membership của đơn bị huỷ khỏi manifest DRAFT trong transaction hoàn tất huỷ, cập nhật parcel count và giữ nguyên manifest SIGNED. Manifest rỗng không còn xuất hiện trong lựa chọn bàn giao.

Worker chuyển booking reference qua carrier port/router tới Mock3PL, gọi cancel theo package reference và chỉ xác nhận khi HTTP 200 trả đúng reference, waybill và trạng thái CANCELLED. Timeout hoặc phản hồi không khớp vẫn cần xác minh lại.

Ops dùng `GET /v1/orders/operations/cancellation-candidates` với `search` (mã đơn chính xác, tối đa 120 ký tự) và `cursor`. Trang tối đa 50 dòng chỉ có mã đơn, nhà bán, tên kho, trạng thái/version và hold reason. Endpoint yêu cầu PLATFORM OPS_DISPATCHER, kiểm tra phân công trực tiếp cho mọi kho con; không nhận tenant/warehouse override. Kiểm thử HTTP xác minh Owner bị từ chối và thu hồi phân công làm mất cả quyền xem lẫn quyền huỷ.
