# ORCA n8n Sprint 3 setup

n8n là integration edge: chỉ gọi public APIs hoặc nhận signed outbound events qua contract của P5.
Container không nhận DATABASE_URL, WORKER_DATABASE_URL hoặc credential PostgreSQL của ORCA;
không ghi stock/ledger trực tiếp. Core API/worker không có `depends_on: n8n`.

## Local setup

```bash
docker compose -f infrastructure/docker/docker-compose.yml --profile demo up -d n8n
docker compose -f infrastructure/docker/docker-compose.yml exec -T n8n \
  n8n import:workflow --separate --input=/workflows
```

Editor ở `http://localhost:5678`; workflows được mount read-only từ thư mục này.
Thực hiện owner setup trong editor và tạo credential **HTTP Header Auth** tên `ORCA Seller JWT`,
header `Authorization`, value `Bearer <access-token Seller Owner/Staff>` bằng login public API.
Chọn credential này trong workflow seller sau import. JSON không chứa token thật; credential ID
là placeholder, phải rebind trên instance mới. Không dùng token platform admin hoặc DB credential.

Hai exports để kiểm tra nền tảng:

- `orca-core-health.json`: Manual Trigger → HTTP GET `/api/health`, timeout 5s, retry tối đa 3 lần.
- `orca-seller-inventory.json`: Manual Trigger → authenticated GET `/api/v1/inventory/stocks`,
  cùng timeout/retry; scoped authorization/RLS do ORCA thực thi.

URL mặc định `https://api.orcaaxis.tech` theo môi trường n8n đã deploy. Với local Compose cùng network,
đổi base URL thành `http://api:3000`; nếu API chạy trên host macOS để đọc DB demo, đổi thành
`http://host.docker.internal:3000`, giữ nguyên path. Chỉ gửi seller JWT tới backend ORCA đúng môi trường. Workflows inactive
sau import, chạy bằng nút Execute workflow; không có webhook public chưa xác thực hoặc lịch tự chạy.
Nếu JWT hết hạn, login lại và cập nhật credential. Smoke read có thể retry vì không thay đổi nghiệp vụ.

Sprint 3 chưa bật Sheets intake/channel sync/weekly report; triển khai theo endpoint/event/schema
được owner P4/P5/P1 chốt. Khi nhận event phải verify chữ ký và replay window theo contract thực tế,
dedup bằng event id, chỉ ACK sau khi đã nhận bền vững; retry edge không được đổi stock/finance.
Không thêm workflow nhận event unsigned để giả lập đã có integration hoàn chỉnh.

## Import validation và outage

Import trong container dùng một lần, không có mạng:

```bash
docker run --rm --network none -v "$PWD/infrastructure/n8n/workflows:/workflows:ro" \
  --entrypoint n8n docker.n8n.io/n8nio/n8n:2.38.7 \
  import:workflow --separate --input=/workflows
```

Import chứng minh JSON hợp lệ trên runtime, không chứng minh HTTP execution. Để smoke end-to-end,
chạy API, login seller, bind credential và execute hai workflows. Dừng n8n:

```bash
docker compose -f infrastructure/docker/docker-compose.yml stop n8n
```

API vẫn login/đọc tồn bình thường; repository integration tests cũng chạy mà không có n8n.
Flow intake → handover phụ thuộc các story core khác; không lấy smoke đọc tồn làm bằng chứng
acceptance toàn bộ NFR-15.

Nguồn runtime: [n8n import/export](https://docs.n8n.io/workflows/export-import/),
[HTTP credentials](https://docs.n8n.io/integrations/builtin/credentials/httprequest/),
[Docker setup](https://docs.n8n.io/hosting/installation/docker/).
