# Thiết kế ORCA: soạn nhiều đơn và phục hồi luồng outbound

Trạng thái: đề xuất chờ duyệt; 05/11/2026. Không phải mô tả tính năng đã triển khai.

## Ý định và căn cứ

Người dùng phản ánh thao tác soạn đơn có vẻ phải xong một đơn mới làm đơn khác, yêu cầu đánh giá đúng nghiệp vụ và cách vận hành khi có 1.000 đơn chờ. Đồng thời yêu cầu rà nghiêm túc từng role, nghiên cứu đối thủ và tối ưu ORCA. Báo cáo đầy đủ: [user-flow audit](../../../../docs/orca-user-flow-audit-20261105.md).

Backend đã có wave tối đa 50 parcels/500 pick lines, một assignee/wave và nhiều wave song song. Vì vậy giải pháp không phải mở nhiều tab hay tăng limit lên 1.000. Thiếu định danh giỏ/kiện tại từng dòng scan và an toàn khi chuyển task là hai điểm phải giải quyết trước khi đưa nhặt nhiều đơn lên xe vào sử dụng rộng.

## Quyết định đề xuất

Giữ React/Vite và modular monolith NestJS/Nx, PostgreSQL RLS, queue/outbox hiện hành. Không package hay microservice mới; không thay FEFO, chính sách tiền, quyền bảy role hoặc protocol carrier mà không đối chiếu contract. Repo policy hiện hành là căn cứ implementation; Report gốc đang khác baseline, chưa xác nhận SRS/diagram phê duyệt. Mọi mở rộng model hoặc grant cần review schema/RLS riêng, không suy diễn là đã được cho phép.

Chọn ba đợt độc lập có gate nghiệm thu. Đây là lựa chọn thiết kế của người thực hiện để dễ kiểm chứng, chưa phải quyết định người dùng đã duyệt.

### Đợt A — tin cậy và phục hồi

1. Dùng cùng classifier retry cho picking/packing/handover. Khi chưa rõ kết quả, khóa payload+operationId+actor/warehouse/resource. Refresh dữ liệu đọc không unmount phần pending. Với chuyển route/reload toàn trang, phải có đường phục hồi qua server operation reference hoặc session draft tối thiểu không chứa PII; thiết kế chi tiết chọn theo contract sẵn có. Logout/đổi principal không được replay command của principal cũ.
2. Chuẩn hóa dimensions theo provider. Physical measurements giữ nguyên; provider payload và conversion policy có phiên bản; rating dùng cùng quy tắc khi ảnh hưởng trọng lượng quy đổi. Không `floor`, không tự round toàn bộ hãng. Cần regression fractional và biên trước khi chốt policy.
3. Chẩn đoán được phân quyền: trạng thái đang chờ/chưa rõ kết quả/lỗi chắc chắn/booking thành công nhưng nhãn chưa sẵn sàng. UI dùng mã allowlist và thông điệp vai trò, thời gian cập nhật, người xử lý và action hợp lệ. Staff không nhận raw carrier payload hoặc thông tin tài chính.
4. Nối contract queue ngoại lệ thực, không dựng mock success cho API chưa có. Read queue và từng command có DTO/version/idempotency/audit/RLS. Ops retry chỉ khi failure chắc chắn và live preconditions đủ; UNKNOWN phải qua tra cứu hoặc adjudication có evidence, confirmed chỉ retry nhãn. Giữ booking history và source price snapshot; định nghĩa rõ tình huống cần quote mới trước command, không âm thầm đổi seller price sau khi đã freeze.
5. Label failures có counter/backoff riêng, một escalation/episode và resolve đúng episode khi đã lưu nhãn thành công. Không nới blanket quyền update exception cho worker. Nhãn operational hiện hành không tự được coi là nhãn hãng; Staff download phải có artifact được duyệt và projection an toàn. Khâu bàn giao không được coi draft/in thành công là physical handover.

### Đợt B — nhiều đơn theo năng lực thực

Manager xem backlog bằng orders/parcels/pick lines và nguyên nhân chưa đủ điều kiện. Preview wave theo kho, capacity xe/giỏ, tối đa 50 parcels và 500 lines. Gợi ý đợt không được tự viết stock/reservation; confirm mới phát hành qua workflow hiện có.

Mỗi wave thuộc một picker; nhiều người chạy nhiều wave. Một tote/slot nhận một parcel tại một thời điểm; cùng parent order ở nhiều kho là nhiều parcel riêng. Mapping chứa warehouse, wave, fulfillment parcel, tote reference và lifecycle; server kiểm live assignment và mapping trên mỗi confirm. Label/tote không chứa COD hay dữ liệu của seller khác. Không cho hai session claim cùng parcel để ghi vật lý đồng thời; claim/release phải có fencing/version. Reassign chỉ phần chưa confirm qua Manager có quyền, giữ actor và provenance phần đã pick; trường hợp hàng trên xe phải ghi nhận bàn giao thực.

Mặc định pilot 20 giỏ/xe, tối đa một xe active mỗi picker, có thể điều chỉnh theo kho sau đo thực. Đây là tham số đề xuất, chưa có endpoint cấu hình. Không phát hành toàn bộ 1.000 đơn thành PICK_ASSIGNED. Planner tôn trọng assignment live, hold, lot eligibility, reservation expiry và WIP. Chiến lược ban đầu theo cutoff rồi tuổi chờ và ổn định theo ID; không tự dùng carrier cost để đổi lot/kho của đơn đã phân bổ. Single-item batch/bulk packing chỉ xét sau pilot cluster; không bỏ kiểm hàng thực để rút ngắn thao tác.

Packing station lấy kiện đã nhặt xong theo queue. Một kiện active/bàn, nhiều bàn song song; chuyển task giữ draft riêng và hàng phải có nhận diện vật lý. Khi nhãn lỗi, giải phóng màn công việc sau khi đã ghi state an toàn, chuyển việc cần sửa sang Ops; không tự đóng gói lại.

### Đợt C — thao tác nhanh và quan sát

Focus bin→SKU→lot→tote→quantity, feedback quét có văn bản/âm thanh tùy chọn, không chỉ màu. Sau partial pick vẫn thể hiện phần còn lại và focus phù hợp; không lặp hiệu ứng vật lý khi retry. Tìm theo order/parcel/tote/wave, scan vào đúng task.

Owner/Staff có refresh và link từ order sang shipment đúng scope. Platform tra cứu chỉ đọc theo projection được duyệt; nếu chưa có contract thì hiển thị unavailable và đường thay thế thật. Finance có business reference và source links trong phạm vi cho phép; không mở seller writes cho Admin/Accountant hoặc tài chính cho Staff.

Dashboard theo warehouse/ca chỉ đếm được dữ liệu có quyền: WIP, blocked/age, ready-pack, ready-label, ready-handover và tải người. Đo thời gian chờ riêng thời gian xử lý. Không xóa các đơn lỗi khỏi chỉ số backlog; không tuyên bố throughput cải thiện trước benchmark.

## Điều kiện thành công

- Xử lý fixture 1.000 orders đa trạng thái/split theo capacity, không timeout request dài để xác nhận toàn bộ. Báo kết quả từng phần; không xác nhận đã giao task khi worker chưa commit.
- Hai hoặc nhiều picker thực sự làm song song với zero double allocation/scan effects; same order nhiều parcels được bảo toàn quantities/COD.
- Sai tote, sai lô, thu hồi quyền, payload đổi cùng operationId đều bị chặn.
- Timeout sau commit và UI navigation/reload không mất đường phục hồi; không replay xuyên principal.
- Decimal measurements không làm terminally fail chỉ vì FE/BE lệch kiểu; provider-specific constraints vẫn giữ.
- Recovery sau sửa account/tariff có đường đi thực; UNKNOWN không duplicate; label-only failure không rebook; incident history không mất.
- Manual carrier sandbox, scanner/keyboard, máy in/khổ giấy, ảnh bằng chứng và role privacy được nghiệm thu riêng. Pass synthetic không thay thế các bước này.
- Chạy các test theo scope và quality gate bắt buộc; giữ nguyên toàn bộ test hiện có. Báo rõ skipped và phần chưa xác minh.

## Phạm vi chưa đưa vào

Không AI tự duyệt/đổi stock hoặc tối ưu route bằng mô hình mới. Không native printer/scale driver mặc định. Không tự thay approved pricing/contract hay carrier settings thật. Không merge/push/deploy trong đợt nghiên cứu. Thời gian và mức tăng năng suất chỉ ước lượng sau khi đo baseline, không cam kết 1.000 đơn trong một khoảng giờ chưa có bằng chứng.

## Bước tiếp theo khi được duyệt

Viết implementation plan cho Đợt A trước, với regression đỏ cho từng defect, contract/API/schema impact và kiểm thử scoped; sau đó pilot Đợt B trên DB disposable và thiết bị kho. Đợt C chọn theo số đo pilot. Có thể duyệt toàn bộ hướng thiết kế nhưng thực thi và nghiệm thu lần lượt để phát hiện lỗi trước khi mở rộng.
