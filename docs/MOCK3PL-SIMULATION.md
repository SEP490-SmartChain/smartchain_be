# Vì sao ORCA vận hành với hãng vận chuyển giả lập (Mock 3PL)

Tài liệu giải thích cho hội đồng lý do toàn bộ luồng vận chuyển của bản demo chạy trên Mock 3PL,
cách code tích hợp GHN/GHTK sandbox vẫn được giữ, và cách bật lại để chứng minh khi cần.
Căn cứ: quyết định kiến trúc ORCA "Failover: Mock 3PL (`apps/mock3pl`) có fault injection"
và Report3 Phụ lục A.

## 1. Vấn đề khi chỉ dùng sandbox của hãng

ORCA phải chứng minh cả vòng đời một kiện: lấy giá → chọn hãng theo rule → tạo vận đơn → bàn giao →
hành trình → giao thành công, giao lỗi hoặc hoàn → đối soát COD → chi trả cho người bán.
Sandbox của GHN/GHTK chỉ phục vụ phần đầu (xác thực, lấy giá, tạo/hủy vận đơn). Phần còn lại không
kiểm chứng được một cách chủ động và lặp lại được:

| Yêu cầu cần chứng minh                                      | Sandbox hãng                                                    | Mock 3PL                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------- |
| Kiện đi hết hành trình tới giao thành công/lỗi/hoàn         | Không chủ động chọn kết quả và thời điểm theo kịch bản          | Kịch bản HAPPY/giao lỗi/hoàn, `fast-forward` từng bước    |
| Webhook trạng thái về ORCA                                  | Cần URL công khai; máy local và mạng hội trường không nhận được | Callback ký HMAC tới `/v1/webhooks/mock3pl`, có retry bền |
| File đối soát COD và tiền hãng chuyển về                    | Không có tiền thật, không có file quyết toán cho đơn sandbox    | Xuất CSV quyết toán v1 cho đúng các kiện đã giao/hoàn     |
| Lỗi hãng: timeout, 5xx, từ chối (failover, circuit breaker) | Không gây lỗi theo ý muốn được                                  | Fault injection theo tỉ lệ lỗi/timeout cấu hình           |
| Kết quả lặp lại giữa các lần chạy                           | Phụ thuộc trạng thái và giới hạn của hãng                       | Theo seed và scenario, chạy lại cho cùng kết quả          |
| Chạy khi mất Internet hoặc hãng bảo trì                     | Không                                                           | Có, chạy trong cùng stack                                 |

Mock 3PL không thay thế việc tích hợp hãng thật. Nó là môi trường để kiểm thử các nhánh mà sandbox
không cho điều khiển, đúng vai trò "Failover: Mock 3PL có fault injection" trong quyết định kiến trúc.

## 2. Một công tắc cho cả hệ thống

Biến `DISPATCH_CARRIER_TRANSPORT` chọn nguồn cho **toàn bộ** lệnh gọi tới hãng của một bản ORCA:

| Lệnh gọi hãng                                 | `CARRIER` (mặc định)          | `MOCK3PL`                                   |
| --------------------------------------------- | ----------------------------- | ------------------------------------------- |
| Ping khi tạo/sửa/kiểm tra tài khoản hãng      | API GHN/GHTK sandbox          | `GET /mock3pl/v1/carriers/:carrier/profile` |
| Kiểm tra địa chỉ lấy hàng GHTK                | `list_pick_add` của GHTK      | Kiểm tra simulator có phản hồi              |
| Lấy giá để tạo rule và lấy giá khi book       | API phí của hãng              | `POST /mock3pl/v1/carriers/:carrier/quote`  |
| Tạo vận đơn, tra cứu, hủy, nhãn               | API hãng                      | API simulator                               |
| Trạng thái hãng trên màn hình hãng vận chuyển | Probe endpoint thật của hãng  | Probe URL simulator                         |
| Webhook trạng thái                            | `/v1/webhooks/carriers/:code` | `/v1/webhooks/mock3pl` (bật khi có secret)  |

Code hiện thực: `CarrierRateQuoteService` (catalog), `RoutingCarrierBookingClient` (dispatch),
`CarrierPingService` (catalog), `CarrierHealthProbeService` (worker). Lấy giá và book luôn đi cùng
một nguồn, nên rule không chọn hãng theo giá của nguồn khác và cước book khớp cước trong file đối soát.

Ràng buộc an toàn:

- `MOCK3PL` chỉ chấp nhận tài khoản `SANDBOX`; tài khoản `PRODUCTION` bị từ chối ở mọi lệnh gọi.
- Ping vẫn là lệnh gọi mạng thật tới simulator: simulator tắt hoặc thiếu cấu hình thì kết nối thất bại.
  Không có đường nào báo thành công khi không gọi được.
- Giá trị công tắc khác `CARRIER`/`MOCK3PL` làm ping, lấy giá và book thất bại.
- Mock 3PL không được Traefik publish ra Internet.

## 3. Bật lại sandbox để chứng minh

Code adapter GHN/GHTK giữ nguyên; contract test của adapter chạy trong mọi lần `npm run check:local`.
Để chứng minh với hãng thật:

1. Dùng một môi trường riêng (DB, Redis queue riêng). Không đổi công tắc trên môi trường đang có
   vận đơn chưa kết thúc: công tắc áp dụng cho mọi lệnh gọi, nên vận đơn tạo bằng nguồn này sẽ bị
   tra cứu/hủy bằng nguồn kia.
2. Đặt `DISPATCH_CARRIER_TRANSPORT=CARRIER`, `CARRIER_ENVIRONMENT=SANDBOX`, khởi động lại `api` và `worker`.
3. Tạo tài khoản hãng bằng token sandbox GHN/GHTK: ORCA ping thật trước khi lưu.
4. Đóng gói một đơn: ORCA lấy giá từ API hãng, book và nhận mã vận đơn sandbox thật; có thể in nhãn,
   tra cứu và hủy.

Các bước sau bàn giao (hành trình, giao/hoàn, đối soát COD, chi trả) chứng minh trên Mock 3PL bằng
`scripts/run-mock3pl-cash-cycle.mjs` (xem `scripts/README-mock3pl-cash-cycle.md`).
