# Xử lý cảnh báo Trivy trong fixture P3

Trivy 0.70.0 báo `stripe-secret-token` mức `CRITICAL` tại fixture `otp-token-fields` của `scripts/p3/check-privacy-evidence.mjs`. Fixture này kiểm tra rule `raw-sensitive-field` của công cụ rà soát evidence P3. Rule dựa trên tên trường `token` và giá trị chưa được che. Nó không phụ thuộc vào định dạng Stripe.

Sau khi được duyệt, thay giá trị mẫu bằng một chuỗi canary rõ ràng không mang định dạng credential của nhà cung cấp. Duy trì kiểm tra riêng cho trường token. Giữ nguyên cấu hình Trivy, mức độ chặn CI và cơ chế quét secret. Phạm vi thay đổi là `scripts/p3/check-privacy-evidence.mjs` và test liên quan `scripts/p3/check-privacy-evidence.test.mjs` nếu cần để chứng minh token được kiểm tra độc lập với OTP.

Chạy `node scripts/p3/check-privacy-evidence.mjs --self-test`, `node --test scripts/p3/check-privacy-evidence.test.mjs`, Prettier, ESLint và `git diff --check`. Chạy lại Trivy cùng phiên bản và bộ lọc CI. Tiêu chí đạt là fixture vẫn báo `raw-sensitive-field`, Trivy không còn báo `stripe-secret-token` ở fixture và mọi phát hiện khác được báo rõ. Không có thay đổi API, dữ liệu hay cấu hình triển khai.
