# Kế hoạch Backend: header của URL tải video nhập kho

## Mục tiêu và phạm vi

Hoàn tất bản vá đang có cho lỗi presign thành công nhưng PUT video bằng app không gửi checksum đã ký. Giữ các thay đổi hiện tại và chỉ sửa thêm runtime nếu kiểm thử chỉ ra lỗi trong phạm vi này.

## Hợp đồng API và dữ liệu

Response presign video nhập kho giữ nguyên các trường hiện có và bổ sung `headers: Record<string, string>`. Adapter trả đủ giá trị mà storage đã ký, gồm `Content-Type` và `x-amz-checksum-sha256` khi dùng R2/S3. Nhánh không có thông tin upload tiếp tục trả map rỗng. Không đổi schema, xác thực, hợp đồng confirm hay cấu hình R2.

## File và chủ sở hữu

Codex quản lý và tích hợp diff. Phần runtime hiện có ở `apps/api/src/app/inventory/mobile-inbound.service-adapter.ts`, `packages/inventory/src/lib/mobile-inbound/shared/entities.ts` và `packages/inventory/src/lib/mobile-inbound/features/video-evidence/video-evidence.service.ts`. Thêm kiểm thử ở `apps/api/src/app/inventory/mobile-inbound.service-adapter.spec.ts`.

## Xác minh và nghiệm thu

- Test adapter dùng kết quả presign có `Content-Type` và checksum mẫu, rồi kiểm tra response trả lại nguyên giá trị cả hai trường.
- Chạy Jest cho mobile inbound và bộ test của storage adapter; kiểm tra typecheck các project bị ảnh hưởng.
- Sau khi có backend và bản app mới, xác minh bằng một lượt tải video trên môi trường được phép: `presign` trả header đã ký, `PUT` thành công, `confirm` chạy và xác minh evidence. Tách bằng chứng kiểm thử local khỏi kết quả R2 thực tế.

## Rủi ro và khôi phục

Việc thêm trường là tương thích với client cũ ở bước đọc response, nhưng client cũ vẫn thiếu checksum khi PUT. Cần đưa backend mới lên và phân phối app mới. Không ghi log presigned URL hoặc credential. Có thể hoàn tác bằng bản release trước; không cần rollback DB. Kế hoạch này không bao gồm deploy production.
