# ORCA-DEBT-PAY-001 · Thanh toán toàn bộ công nợ để rút hàng

**Dự án ORCA · Đang kiểm thử hoặc review · 02/12/2026 (Việt Nam).** Chủ trì là Codex Master. Kế hoạch chung cho hai checkout trong `/Users/vtafi/Project/University`. Backend `smartchain_be` ở `feat/api-v2@937855c5`, frontend `smartchain_fe` ở `develop@e8bd22c`. Cả hai có thay đổi chưa commit, gồm schema, nghiệp vụ rút hàng và bản dịch.

## Mục tiêu và quyết định nghiệp vụ

- **Yêu cầu ngày 02/12/2026.** Chủ cửa hàng có thể trả toàn bộ số nợ hoạt động bằng một lần chuyển tiền, kể cả khi nợ cao hơn số tiền đang thu theo hóa đơn. Khi tiền đã ghi sổ, chủ cửa hàng có thể gửi yêu cầu rút hàng nếu đáp ứng các điều kiện còn lại.
- **Đã chốt ngày 02/12/2026, 22:46 (Việt Nam).** Người dùng duyệt kế hoạch trong chat và yêu cầu ghi rõ từng khoản trên bill. Đặt nút **Thanh toán toàn bộ công nợ** ngay tại ô **Nợ chưa thanh toán** trên **Bảng kê & sổ tiền**. Chủ cửa hàng có thể dùng luồng trong giai đoạn tạm dừng dịch vụ còn công nợ. Hiển thị QR riêng, tổng thanh toán, từng dòng có loại khoản tiền, số tiền và mã nguồn hoặc mã hóa đơn. Lưu các dòng hạch toán thực tế để xem lại sau đối soát.
- **Ví dụ nghiệm thu.** Nợ 4.083.698đ, gồm một hóa đơn phí gói còn phải thu 4.000.000đ đã ghi nợ hoạt động. Khi xác minh một giao dịch đúng 4.083.698đ, sổ hoạt động nhận một khoản ghi có 4.083.698đ, hóa đơn được phân bổ 4.000.000đ, còn 83.698đ trả phần nợ ngoài hóa đơn. Nếu không có phát sinh mới, nợ về 0đ. Cọc riêng vẫn là 3.000.000đ. Yêu cầu rút hàng do chủ cửa hàng chủ động gửi. Việc đóng hợp đồng tiếp tục qua quy trình tất toán.

## Hiện trạng đã đối chiếu

- `packages/billing/src/lib/services/ledger-query.service.ts` tính nợ theo số dư hoạt động. `SellerPayoutWorkspace.tsx` dẫn đến danh sách hóa đơn. `FulfillmentBilling.tsx` cộng phần còn phải thu của những hóa đơn đang hiển thị.
- `packages/db/prisma/migrations/20261201090000_sepay_plan_invoice_match/migration.sql` khớp mã hóa đơn và đúng số còn phải trả của chứng từ PLAN hoặc ONBOARDING. Đổi số tiền trên QR của hóa đơn thuê bao sẽ không đáp ứng quy tắc khớp hiện tại.
- `packages/orders/src/lib/services/seller-withdrawal.service.ts` kiểm tra lại điều kiện ở server lúc tạo yêu cầu. Hàm `orca_withdrawal_eligible` kiểm tra số dư OPERATING hiệu lực từ 0 trở lên và hợp đồng hợp lệ. Địa chỉ, số lượng và tồn khả dụng còn được kiểm tra khi tạo.

## Hợp đồng API, dữ liệu và ghi nhận tiền

1. Bổ sung `POST /v1/billing/ledger/debt-payments` nhận khóa chống lặp. Server suy ra seller từ danh tính chủ cửa hàng, đọc số dư có hiệu lực và phần nghĩa vụ hoạt động còn mở đã thực sự ghi vào sổ, sau các khoản đã trả và đã bù trừ. Trả số VND dạng chuỗi, mã yêu cầu, mã chuyển khoản riêng, thời điểm tính, chi tiết phân bổ và hướng dẫn chuyển tiền. Tái sử dụng yêu cầu đang chờ với cùng số liệu. Nợ bằng 0 thì trả trạng thái đã hết nợ và không cấp QR.
2. Bổ sung `GET /v1/billing/ledger/debt-payments/:id` theo quyền sở hữu. Trạng thái gồm chờ chuyển, đã ghi sổ, cần đối soát hoặc đã được thay thế. Sau khi được xác minh, trả số dư thực tế mới nhất. Màn hình đọc lại sổ và hóa đơn, sau đó dẫn đến luồng rút hàng khi đã hết nợ. Backend rút hàng vẫn kiểm tra tại thời điểm gửi.
3. Migration bổ sung yêu cầu thanh toán có seller, mã tham chiếu duy nhất, số tiền, chi tiết phân bổ tại thời điểm lập, trạng thái và liên kết chứng từ thu. Liên kết cùng tenant, RLS và khóa duy nhất cho retry. Dùng payment transaction, allocation, ledger và outbox hiện có. Việc tạo QR chỉ lưu yêu cầu thu. Loại trừ nghĩa vụ cọc, hóa đơn tổng hợp phí đã ghi sổ và mọi khoản chưa ghi nợ hoạt động. Khi có nhiều hóa đơn đủ điều kiện, phân bổ từ hạn thanh toán sớm nhất rồi theo ID, tối đa bằng số thu và số còn thiếu từng nghĩa vụ.
4. Bộ xử lý SePay phân biệt chính xác mã trả nợ và mã trả hóa đơn. Với giao dịch đã xác minh đúng tài khoản nhận, tham chiếu và số tiền, khóa các bản ghi trong cùng giao dịch DB, đọc lại số dư và số tiền được phân bổ, ghi biên nhận, phân bổ hóa đơn, một dòng ghi có hoạt động, cập nhật trạng thái và phát sự kiện sau commit qua outbox. Khoản 83.698đ trong ví dụ được thể hiện trên chứng từ thu là phần trả nợ sổ. Giữ được quan hệ kiểm toán từ giao dịch ngân hàng đến từng khoản.
5. COD, hóa đơn riêng, phí mới hoặc thanh toán ở tab khác có thể làm số tiền cũ mất hiệu lực. Trước chuyển, cho chủ cửa hàng làm mới yêu cầu. Nếu tiền thực đã tới nhưng sai số, đến theo mã cũ hoặc cách phân bổ đã thay đổi, lưu bằng chứng vào hàng đợi đối soát và hiển thị đang đối soát khi nhận diện được yêu cầu. Kế toán xử lý trên đúng giao dịch và seller, có xác minh và lịch sử, kể cả khi chỉ có nợ sổ. Một giao dịch chỉ được hạch toán một lần giữa các luồng tự động và thủ công. Giao diện trong trạng thái này không mời chuyển tiền lần hai.

## Phạm vi file và trách nhiệm

- **Backend Billing và DB.** Codex Master sở hữu schema, migration bổ sung, DTO và hợp đồng hai repo. Các vị trí triển khai gồm `apps/api/src/app/billing/`, `packages/billing/src/lib/{services,dto}/`, wiring và exports của package billing, `packages/db/prisma/schema.prisma`, một migration mới cùng kiểm thử DB. Tái sử dụng cấu hình ngân hàng của `invoice-query.service.ts`, admission của `sepay-webhook.service.ts` và nghiệp vụ trong `sepay-reconciliation.service.ts`. Mở rộng quyền theo hành động cho chủ cửa hàng và kế toán trong phạm vi tương ứng.
- **Frontend.** `src/features/tenants/components/SellerPayoutWorkspace.tsx`, component thanh toán công nợ trong cùng feature, API và schema cùng feature, giao diện đối soát giao dịch của kế toán, `messages/{vi,en}.json` và kiểm thử liên quan trong `tests/`. Dùng lại phần thể hiện QR và thông tin tài khoản của `InvoiceBankTransfer.tsx`; duy trì luồng trả từng hóa đơn.
- **Tích hợp.** Kiểm tra luồng rút hàng qua entry point hiện có trong orders. Giữ dữ liệu mẫu tài chính trong fixtures tổng hợp. Codex Quality Reviewer đọc diff độc lập và đối chiếu bằng chứng trước bàn giao.

## Mốc nghiệm thu, kiểm thử và hoàn tác

| Mốc                        | Bằng chứng cần có                                                                                                                                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Số tiền và phân quyền   | Chủ cửa hàng lấy được đúng số nợ cả lúc tạm dừng. Staff và seller khác bị từ chối. Bao phủ nợ bằng 0, chỉ có nợ sổ, nhiều hóa đơn, đã trả một phần và đã bù trừ.                                                                                |
| 2. Thu tiền nguyên tử      | Ví dụ 4.083.698đ qua webhook thật trong môi trường kiểm thử đạt kết quả ở trên. Chứng từ fulfillment lịch sử và cọc khớp trước/sau. Webhook lặp, hai tab, thu theo hóa đơn đồng thời và giao dịch lỗi giữa chừng vẫn cho một kết quả nhất quán. |
| 3. Đối soát và tương thích | Mã cũ, sai mã, chuyển dư/thiếu và COD đến giữa hai bước có đường xử lý bằng chứng. Kiểm tra trả hóa đơn riêng và dữ liệu cũ sau migration.                                                                                                      |
| 4. Hành trình rút hàng     | Test giao diện và API từ nút đến QR, xác minh và làm mới. Trước ghi sổ, nợ vẫn chặn rút. Sau ghi sổ, chủ cửa hàng có hợp đồng, địa chỉ và tồn khả dụng hợp lệ tạo được yêu cầu rút. Phí mới làm âm sổ sẽ chặn theo số dư mới.                   |
| 5. Review và CI từ xa      | Review độc lập diff, migration/RLS, phân bổ và phục hồi retry. Ghi link và kết quả CI từ xa cho build, typecheck, lint, unit, DB/integration và kiểm thử giao diện theo khả năng thực tế của từng repo.                                         |

**Hoàn tác.** Dừng phát hành QR mới trước. Duy trì khả năng nhận, tra cứu và đối soát những mã đã phát hành. Bảo toàn sổ, bằng chứng và phân bổ đã xác minh. Dùng migration bổ sung và cơ chế điều chỉnh có kiểm toán cho sai lệch đã ghi sổ.

## Tiến độ ngày 02/12/2026

- Đã triển khai API chủ cửa hàng, xử lý giao dịch SePay và đối soát thủ công, bill có từng dòng số tiền và điều hướng tới form rút hàng. Giao dịch ngân hàng thứ hai dùng cùng mã cần kế toán xác minh và được lưu thành biên nhận riêng liên kết mã gốc. Hệ thống kiểm tra lại số nợ khi làm mới QR và khi xác minh giao dịch.
- Đã chạy kiểm tra riêng. Billing đạt 50 test trong 4 suite. Ma trận quyền API đạt 986 test. File test hóa đơn frontend đạt 10 test, gồm render bill tiếng Việt có phí gói, cước vận chuyển và COD. TypeScript frontend, TypeScript API, lint các file frontend của luồng thanh toán, Prisma validate và kiểm tra diff đều đạt.
- Codex Quality Reviewer đã kiểm tra lại bản sửa số dư trên yêu cầu cũ và mã fixture SQL. Các nghĩa vụ DEBT/CLOSEOUT cũ thiếu liên kết với nguồn ghi nợ cần đối soát riêng. Quy trình đóng hợp đồng tiếp tục kiểm tra nghĩa vụ còn mở.
- **CI từ xa và luồng PostgreSQL Chưa xác minh.** Đã bổ sung kịch bản SQL thu đúng 4.083.698đ, chuyển lại cùng mã, chuyển thiếu và đối soát. Test rút hàng kiểm tra lúc có nợ, sau khi tạo mã và sau khi webhook xác minh. Bộ duyệt lệnh từ chối mở Docker Desktop để chạy PostgreSQL tạm vì quy tắc cấm CI local. Bước tiếp theo là đưa đúng bản sửa lên ref kiểm thử được cấp quyền, chạy kiểm tra từ xa rồi cập nhật số mốc đạt.
