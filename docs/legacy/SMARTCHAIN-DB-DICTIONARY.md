# Tài liệu SmartChain cũ chỉ để tra lịch sử

Bản trước chỉnh sửa ngày 02/10/2026. Có mô tả đã lỗi thời so với schema và ORCA SRS. Không dùng làm convention hoặc thiết kế hiện hành.

# SmartChain — Từ điển dữ liệu (Data Dictionary)

Giải thích **từng bảng dùng để làm gì** và **từng cột phục vụ việc gì**.
62 bảng PostgreSQL + 3 collection MongoDB.

---

## Quy ước chung — đọc một lần, áp dụng cho mọi bảng

Để bảng mô tả không lặp lại, những cột sau **không liệt kê lại** ở từng bảng:

| Cột          | Có ở đâu                       | Dùng để làm gì                                                                                                                                                             |
| ------------ | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`         | Mọi bảng (trừ bảng trung gian) | Khoá chính, kiểu UUID sinh ở tầng ứng dụng. Dùng UUID thay vì số tự tăng vì đơn có thể được tạo song song ở nhiều worker, và vì UUID không để lộ số lượng bản ghi ra ngoài |
| `tenant_id`  | Mọi bảng thuộc phạm vi tenant  | Cột mà **RLS policy** kiểm tra. Có mặt kể cả khi suy ra được qua khoá ngoại — đổi một cột lấy một policy đồng nhất, không phải viết subquery lồng nhau                     |
| `created_at` | Mọi bảng                       | Thời điểm tạo. Dùng để sắp xếp, lọc theo kỳ và tính chỉ số                                                                                                                 |
| `updated_at` | Mọi bảng                       | Thời điểm sửa gần nhất. Dùng cho đồng bộ tăng dần và phát hiện xung đột                                                                                                    |
| `deleted_at` | Bảng dữ liệu chủ               | Xoá mềm. Bảng nhật ký (chỉ ghi thêm) **không có** cột này                                                                                                                  |

---

# MODULE `iam` — Danh tính và quản trị nền tảng

## 1. `tenants`

**Bảng này để làm gì:** gốc của toàn bộ mô hình multi-tenant. Mỗi dòng là một doanh nghiệp
khách hàng. Mọi bảng nghiệp vụ khác đều trỏ về đây qua `tenant_id`, và RLS policy so sánh với
khoá chính của bảng này.

| Trường   | Kiểu | Trường này để làm gì                                                                                                                                      |
| -------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`   | text | Tên doanh nghiệp, hiển thị trên giao diện và trong email                                                                                                  |
| `slug`   | text | Định danh ngắn không dấu, duy nhất toàn hệ thống. Dùng dựng URL webhook công khai và subdomain, vì `name` có dấu tiếng Việt và có thể trùng               |
| `status` | enum | `ACTIVE` hoặc `SUSPENDED`. Guard ở tầng API đọc cột này trước mọi request; `SUSPENDED` thì chặn toàn bộ (BR-28). Đây là cột phục vụ BUC-07 khoá/mở tenant |

## 2. `subscription_plans`

**Bảng này để làm gì:** danh mục gói dịch vụ. Dùng chung toàn hệ thống, không thuộc tenant nào.
Không có tích hợp thanh toán (LI-2), bảng này chỉ định nghĩa hạn mức để đối chiếu.

| Trường           | Kiểu | Trường này để làm gì                                                                                          |
| ---------------- | ---- | ------------------------------------------------------------------------------------------------------------- |
| `code`           | text | `BASIC` / `PRO` / `ENTERPRISE`. Mã dùng trong code; tách khỏi `name` để đổi tên hiển thị không phải sửa logic |
| `name`           | text | Tên hiển thị cho người dùng                                                                                   |
| `order_quota`    | int  | Hạn mức đơn/tháng. Đối chiếu với `tenant_usage_counters.order_count` để cảnh báo hoặc chặn                    |
| `api_call_quota` | int  | Hạn mức lời gọi API/tháng, phục vụ BUC-20                                                                     |

## 3. `tenant_subscriptions`

**Bảng này để làm gì:** ghi nhận tenant nào đang dùng gói nào trong khoảng thời gian nào. Tách
khỏi `tenants` vì một tenant có lịch sử nhiều gói theo thời gian.

| Trường                   | Kiểu | Trường này để làm gì                                                                                              |
| ------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------- |
| `tenant_id`              | UUID | Tenant thuê gói                                                                                                   |
| `plan_id`                | UUID | Gói được thuê                                                                                                     |
| `status`                 | enum | `ACTIVE` / `EXPIRED` / `CANCELLED`. Cần cột này để phân biệt gói đang dùng với gói đã hết hạn còn giữ làm lịch sử |
| `start_date`, `end_date` | date | Khoảng hiệu lực. `end_date` NULL nghĩa là chưa xác định ngày kết thúc                                             |

> Ràng buộc: mỗi tenant chỉ một dòng `ACTIVE` — partial unique index trên `(tenant_id)` khi
> `status = 'ACTIVE'`.

## 4. `tenant_usage_counters`

**Bảng này để làm gì:** đếm thực tế tenant đã tiêu thụ bao nhiêu trong từng kỳ (BUC-20). Không
có bảng này thì `order_quota` chỉ là con số nằm không, không so được với gì.

| Trường           | Kiểu | Trường này để làm gì                                                                            |
| ---------------- | ---- | ----------------------------------------------------------------------------------------------- |
| `tenant_id`      | UUID |                                                                                                 |
| `period`         | text | Kỳ tính dạng `2026-08`. Dùng chuỗi thay vì khoảng ngày để cộng dồn bằng `ON CONFLICT` cho nhanh |
| `order_count`    | int  | Số đơn đã tiếp nhận trong kỳ                                                                    |
| `api_call_count` | int  | Số lời gọi API trong kỳ                                                                         |

> `UNIQUE (tenant_id, period)`. Tăng bằng `INSERT ... ON CONFLICT DO UPDATE SET order_count = order_count + 1`
> để nhiều worker cộng song song không mất số.

## 5. `users`

**Bảng này để làm gì:** nhân sự của tenant — người đăng nhập vào workspace. **Chỉ chứa người
thuộc một tenant**; Super Admin nằm ở bảng riêng (mục 6).

| Trường              | Kiểu        | Trường này để làm gì                                                                                                                    |
| ------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`         | UUID        | Nhân viên thuộc doanh nghiệp nào. **NOT NULL** — chính điều này giữ cho RLS policy không có ngoại lệ                                    |
| `email`             | text        | Định danh đăng nhập. Duy nhất **theo tenant**, không phải toàn hệ thống — hai doanh nghiệp khác nhau được phép có nhân viên trùng email |
| `password_hash`     | text        | Băm bằng Argon2id. Không bao giờ lưu mật khẩu gốc                                                                                       |
| `full_name`         | text        | Tên hiển thị trong giao diện và nhật ký audit                                                                                           |
| `phone`             | text        | Số điện thoại cá nhân của người dùng, nullable cho các tài khoản cũ; nếu có phải gồm 10 chữ số và bắt đầu bằng `0`                      |
| `avatar_url`        | text        | URL hoặc định danh ảnh đại diện đã hoàn tất upload; nullable                                                                            |
| `status`            | enum        | `ACTIVE` / `LOCKED`. Cột phục vụ BUC-13 khoá/mở tài khoản nhân viên                                                                     |
| `email_verified_at` | timestamptz | NULL = chưa xác thực email, chưa cho đăng nhập (BUC-02)                                                                                 |
| `last_login_at`     | timestamptz | Phát hiện tài khoản bỏ hoang, và hiển thị trong console quản trị                                                                        |

## 6. `platform_users`

**Bảng này để làm gì:** tài khoản Super Admin của nền tảng. Tách khỏi `users` là quyết định có
chủ đích: nếu để chung, `users.tenant_id` phải cho phép NULL, và RLS policy
`tenant_id = current_tenant` sẽ loại mất Super Admin — buộc phải thêm nhánh bypass. Mọi nhánh
bypass RLS đều là một lỗ hổng chờ xảy ra.

| Trường          | Kiểu | Trường này để làm gì   |
| --------------- | ---- | ---------------------- |
| `email`         | text | Duy nhất toàn hệ thống |
| `password_hash` | text | Argon2id               |
| `full_name`     | text |                        |
| `status`        | enum | `ACTIVE` / `LOCKED`    |

## 7. `user_tokens`

**Bảng này để làm gì:** một bảng cho cả ba loại token dùng-một-lần gửi qua email — xác thực
email (BUC-02), đặt lại mật khẩu (BUC-04), và lời mời nhân viên (BUC-11). Gộp vì cả ba có vòng
đời giống hệt nhau: sinh ra, gửi đi, hết hạn hoặc bị dùng.

| Trường       | Kiểu        | Trường này để làm gì                                                                                         |
| ------------ | ----------- | ------------------------------------------------------------------------------------------------------------ |
| `user_id`    | UUID        | Token này thuộc về ai                                                                                        |
| `tenant_id`  | UUID        |                                                                                                              |
| `type`       | enum        | `EMAIL_VERIFY` / `PASSWORD_RESET` / `INVITATION`. Quyết định luồng xử lý khi người dùng bấm vào link         |
| `token_hash` | text        | **Chỉ lưu bản băm**. Nguyên văn chỉ tồn tại trong email đã gửi — rò database cũng không chiếm được tài khoản |
| `expires_at` | timestamptz | Hạn dùng. Token đặt lại mật khẩu thường 15 phút, lời mời 7 ngày                                              |
| `used_at`    | timestamptz | Có giá trị = đã dùng. Chống dùng lại cùng một link nhiều lần                                                 |

## 8. `roles`

**Bảng này để làm gì:** danh mục vai trò. Dùng chung toàn hệ thống, **không theo tenant**, vì
BUC-14/15 chỉ cho xem và gán vai trò, không cho tenant tạo vai trò tuỳ biến.

| Trường        | Kiểu | Trường này để làm gì                                                                            |
| ------------- | ---- | ----------------------------------------------------------------------------------------------- |
| `code`        | text | `SUPER_ADMIN` / `TENANT_ADMIN` / `DISPATCHER` / `ACCOUNTANT`. Mã dùng trong code và trong guard |
| `name`        | text | Tên hiển thị                                                                                    |
| `description` | text | Giải thích cho người quản trị biết vai trò này làm được gì                                      |

## 9. `permissions`

**Bảng này để làm gì:** quyền hạt mịn. Tách khỏi `roles` để đổi quyền của một vai trò mà không
phải sửa code — thêm một dòng vào `role_permissions` là xong.

| Trường        | Kiểu | Trường này để làm gì                                                                                             |
| ------------- | ---- | ---------------------------------------------------------------------------------------------------------------- |
| `code`        | text | Dạng `<đối tượng>.<hành động>`, ví dụ `rule.write`, `credential.write`. Guard ở tầng API kiểm tra đúng chuỗi này |
| `description` | text |                                                                                                                  |

## 10. `role_permissions`

**Bảng này để làm gì:** bảng trung gian nối vai trò với quyền (quan hệ nhiều-nhiều).

| Trường          | Kiểu | Trường này để làm gì                   |
| --------------- | ---- | -------------------------------------- |
| `role_id`       | UUID | Khoá chính tổ hợp cùng `permission_id` |
| `permission_id` | UUID |                                        |

## 11. `user_roles`

**Bảng này để làm gì:** bảng trung gian gán vai trò cho người dùng (BUC-15). Nhiều-nhiều vì một
người có thể vừa là DISPATCHER vừa là ACCOUNTANT.

| Trường      | Kiểu | Trường này để làm gì                                                |
| ----------- | ---- | ------------------------------------------------------------------- |
| `user_id`   | UUID | Khoá chính tổ hợp cùng `role_id`                                    |
| `role_id`   | UUID |                                                                     |
| `tenant_id` | UUID | Có mặt để RLS áp được policy trực tiếp, không phải join qua `users` |

## 12. `refresh_tokens`

**Bảng này để làm gì:** quản lý phiên đăng nhập dài hạn. Access token JWT sống ngắn và không lưu
ở đâu; refresh token sống dài nên phải theo dõi được để thu hồi (BUC-05).

| Trường       | Kiểu        | Trường này để làm gì                                                                                           |
| ------------ | ----------- | -------------------------------------------------------------------------------------------------------------- |
| `user_id`    | UUID        | Chủ token                                                                                                      |
| `tenant_id`  | UUID        |                                                                                                                |
| `token_hash` | text        | Chỉ lưu bản băm, cùng lý do với `user_tokens`                                                                  |
| `expires_at` | timestamptz | Hạn dùng                                                                                                       |
| `revoked_at` | timestamptz | Có giá trị = phiên đã bị thu hồi. Đăng xuất ghi vào đây; đổi mật khẩu thì thu hồi hàng loạt mọi phiên của user |

> Access token bị vô hiệu ngay lập tức qua **JWT blacklist trên Redis**, không lưu ở PostgreSQL —
> vì đó là dữ liệu sống rất ngắn và bị đọc ở mọi request.

## 13. `tenant_settings`

**Bảng này để làm gì:** cấu hình dạng khoá–giá trị theo tenant. Dùng cho những tuỳ chọn ít, đơn
lẻ, không đáng tạo bảng riêng. Những thứ có cấu trúc hoặc có thứ tự (như chuỗi fallback) **không**
để ở đây.

| Trường      | Kiểu | Trường này để làm gì                                    |
| ----------- | ---- | ------------------------------------------------------- |
| `tenant_id` | UUID |                                                         |
| `key`       | text | Ví dụ `FULFILLMENT_STRATEGY`. `UNIQUE (tenant_id, key)` |
| `value`     | text | Ví dụ `NEAREST`                                         |

## 14. `system_settings`

**Bảng này để làm gì:** cấu hình cấp nền tảng, áp cho mọi tenant. Ví dụ ngưỡng khớp đối soát mặc
định, số lần retry tối đa.

| Trường  | Kiểu | Trường này để làm gì |
| ------- | ---- | -------------------- |
| `key`   | text | Khoá chính           |
| `value` | text |                      |

## 15. `webhook_endpoints`

**Bảng này để làm gì:** nơi tenant khai báo địa chỉ nhận sự kiện đẩy ra (FE-04, BUC-09). Đây
cũng chính là chỗ **n8n đăng ký như một subscriber bình thường** — `fanout` không phân biệt được
đâu là n8n, đâu là ERP của khách, và đó là lý do tắt n8n không ảnh hưởng gì.

| Trường        | Kiểu    | Trường này để làm gì                                                                                                                            |
| ------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`   | UUID    |                                                                                                                                                 |
| `url`         | text    | Địa chỉ HTTPS nhận sự kiện                                                                                                                      |
| `secret`      | text    | Khoá ký HMAC-SHA256, mã hoá at-rest. Bên nhận dùng để xác minh gói tin đúng là từ SmartChain                                                    |
| `event_types` | text[]  | Danh sách loại sự kiện đăng ký, ví dụ `{shipment.created, shipment.delivered}`. Không đăng ký thì không gửi — tránh làm ngập endpoint của khách |
| `is_active`   | boolean | Tắt tạm thời mà không phải xoá cấu hình                                                                                                         |

## 16. `webhook_deliveries`

**Bảng này để làm gì:** nhật ký từng lần gửi webhook kèm trạng thái thử lại (BUC-78). Endpoint
của khách hay chết, nên phải theo dõi được đã thử mấy lần và khi nào thử tiếp.

| Trường            | Kiểu        | Trường này để làm gì                                                                            |
| ----------------- | ----------- | ----------------------------------------------------------------------------------------------- |
| `tenant_id`       | UUID        |                                                                                                 |
| `endpoint_id`     | UUID        | Gửi tới endpoint nào                                                                            |
| `event_id`        | UUID        | Trỏ về `outbox_events.id` — truy ngược được sự kiện gốc                                         |
| `status`          | enum        | `PENDING` / `DELIVERED` / `FAILED` / `EXHAUSTED`. `EXHAUSTED` = hết số lần thử, cần người xử lý |
| `attempts`        | int         | Số lần đã thử                                                                                   |
| `response_code`   | int         | Mã HTTP nhận được, giúp phân biệt lỗi mạng với lỗi 4xx của khách                                |
| `last_error`      | text        | Nội dung lỗi gần nhất, để người vận hành đọc mà không phải mở log                               |
| `next_attempt_at` | timestamptz | Thời điểm thử lại theo backoff. Job quét bảng này bằng partial index nên rất nhẹ                |

## 16A. `tenant_api_keys`

**Bảng này để làm gì:** xác thực các hệ thống bên ngoài như ERP, website hoặc sàn khi chúng chủ
động gọi API vào SmartChain. Đây là khoá machine-to-machine, không phải token đăng nhập của
người dùng và cũng không phải credential để SmartChain gọi sang carrier.

| Trường         | Kiểu        | Trường này để làm gì                                                          |
| -------------- | ----------- | ----------------------------------------------------------------------------- |
| `tenant_id`    | UUID        | Khoá chỉ được phép truy cập dữ liệu của tenant này                            |
| `name`         | text        | Tên gợi nhớ, ví dụ `Odoo Production` hoặc `Website Warehouse Sync`            |
| `key_prefix`   | text        | Phần đầu không bí mật, dùng xác định khoá khi request tới và hiển thị trên UI |
| `key_hash`     | text        | Chỉ lưu SHA-256 của API key; nguyên văn chỉ hiển thị đúng một lần khi tạo     |
| `scopes`       | text[]      | Phạm vi được phép, ví dụ `catalog:write`, `orders:write`, `inventory:write`   |
| `status`       | enum        | `ACTIVE` / `REVOKED`                                                          |
| `expires_at`   | timestamptz | NULL = không tự hết hạn; nên bắt buộc với tích hợp tạm thời                   |
| `last_used_at` | timestamptz | Phát hiện khoá bỏ hoang hoặc hoạt động bất thường                             |
| `revoked_at`   | timestamptz | Thời điểm thu hồi; giữ lịch sử thay vì xoá cứng                               |

> Index duy nhất trên `key_prefix`; khi xác thực, tìm bằng prefix rồi so sánh `key_hash`. Không
> log API key nguyên văn vào request log. Vì tenant chưa biết trước khi tìm được key, RLS policy
> `api_key_prefix_lookup` cho phép đọc đúng một dòng còn hiệu lực theo `app.api_key_prefix`.

## 16B. `integration_connections`

**Bảng này để làm gì:** lưu kết nối theo chiều SmartChain chủ động gọi sang ERP, marketplace
hoặc sales channel, đặc biệt với các hệ thống dùng OAuth2. Tách khỏi `tenant_api_keys` vì API key
ở bảng trên dùng cho chiều hệ thống ngoài gọi **vào** SmartChain.

| Trường                    | Kiểu        | Trường này để làm gì                                                                 |
| ------------------------- | ----------- | ------------------------------------------------------------------------------------ |
| `tenant_id`               | UUID        |                                                                                      |
| `provider`                | text        | `ODOO` / `SHOPIFY` / `SHOPEE` / `TIKTOK_SHOP`...                                     |
| `name`                    | text        | Tên gợi nhớ khi một tenant có nhiều kết nối cùng provider                            |
| `environment`             | enum        | `SANDBOX` / `PRODUCTION`                                                             |
| `auth_type`               | enum        | `API_KEY` / `BASIC` / `OAUTH2`                                                       |
| `encrypted_credentials`   | JSONB       | Access token, refresh token hoặc secret, mã hoá at-rest                              |
| `access_token_expires_at` | timestamptz | Metadata không bí mật để job biết khi nào cần refresh mà không phải giải mã mọi dòng |
| `status`                  | enum        | `UNVERIFIED` / `CONNECTED` / `FAILED` / `REVOKED`                                    |
| `last_sync_at`            | timestamptz | Lần đồng bộ thành công gần nhất                                                      |
| `last_error`              | text        | Lỗi gần nhất để tenant tự xử lý cấu hình                                             |

---

# MODULE `catalog` — Dữ liệu chủ

## 17. `warehouses`

**Bảng này để làm gì:** kho logic của tenant. "Logic" vì SmartChain không phải WMS (LI-3) —
không quản lý vị trí kệ hàng, chỉ cần biết kho tồn tại ở đâu để chọn kho xuất và lấy địa chỉ
lấy hàng.

| Trường                                        | Kiểu  | Trường này để làm gì                                                                                |
| --------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------- |
| `tenant_id`                                   | UUID  | Một kho chỉ thuộc một tenant (BR-02)                                                                |
| `code`                                        | text  | Mã kho do tenant đặt, `UNIQUE (tenant_id, code)`. Dùng khi nhập tồn kho từ ERP bằng mã thay vì UUID |
| `name`                                        | text  | Tên hiển thị                                                                                        |
| `address`                                     | text  | Địa chỉ lấy hàng — **bắt buộc**, vì payload tạo vận đơn cần địa chỉ người gửi                       |
| `province_code`, `district_code`, `ward_code` | text  | Địa giới nơi lấy hàng. Cần đủ ba cấp vì hãng vận chuyển yêu cầu mã phường/xã                        |
| `latitude`, `longitude`                       | float | Toạ độ, dùng cho thuật toán chọn kho gần nhất                                                       |
| `daily_capacity`                              | int   | Sức chứa xử lý đơn/ngày. Kho đã đầy thì thuật toán phân bổ bỏ qua                                   |
| `priority`                                    | int   | Thứ tự ưu tiên khi hai kho có khoảng cách xấp xỉ nhau — để tenant chỉ định kho chính                |
| `status`                                      | enum  | `ACTIVE` / `INACTIVE`. Kho phải ACTIVE mới được chọn (BR-07)                                        |

## 18. `warehouse_blackouts`

**Bảng này để làm gì:** khoảng thời gian kho tạm ngừng nhận đơn — kiểm kê, nghỉ lễ, sửa chữa.
Tách khỏi `status` vì đây là ngừng **có thời hạn định trước**, khai báo sẵn từ trước.

| Trường               | Kiểu        | Trường này để làm gì                                                                     |
| -------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| `tenant_id`          | UUID        |                                                                                          |
| `warehouse_id`       | UUID        | Kho bị ảnh hưởng                                                                         |
| `start_at`, `end_at` | timestamptz | Khoảng ngừng. Thuật toán phân bổ kiểm tra thời điểm hiện tại có rơi vào khoảng này không |
| `reason`             | text        | Lý do, hiển thị cho người điều phối                                                      |

## 19. `products`

**Bảng này để làm gì:** danh mục SKU của tenant. Quan trọng nhất là **kích thước và trọng
lượng** — đây là dữ liệu đầu vào để tính trọng lượng quy đổi thể tích, từ đó ra cước.

| Trường                               | Kiểu           | Trường này để làm gì                                                                                                                        |
| ------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                          | UUID           |                                                                                                                                             |
| `sku`                                | text           | Mã sản phẩm. `UNIQUE (tenant_id, sku) WHERE deleted_at IS NULL` — partial index để xoá mềm rồi tạo lại cùng mã vẫn được                     |
| `name`                               | text           | Tên sản phẩm                                                                                                                                |
| `weight_g`                           | int            | Trọng lượng thực, đơn vị gram. Dùng int thay vì float để tránh sai số cộng dồn khi nhiều món trong một đơn                                  |
| `length_cm`, `width_cm`, `height_cm` | decimal(8,2)   | Kích thước. Nhân ba rồi chia `volumetric_divisor` ra trọng lượng quy đổi thể tích (BR-23)                                                   |
| `declared_value`                     | decimal(14,2)  | Giá trị khai báo. Dùng tính **tỷ trọng phân bổ COD** khi tách đơn (FE-28) — đơn con nào chứa hàng giá trị cao hơn thì gánh phần COD lớn hơn |
| `is_fragile`                         | boolean        | Hàng dễ vỡ; Rule Engine loại dịch vụ không nhận loại hàng này hoặc yêu cầu đóng gói riêng                                                   |
| `contains_liquid`                    | boolean        | Có chứa chất lỏng; dùng kiểm tra giới hạn vận chuyển, đặc biệt với đường hàng không                                                         |
| `contains_battery`                   | boolean        | Có pin hoặc thiết bị chứa pin; dùng áp quy tắc an toàn của carrier                                                                          |
| `is_magnetic`                        | boolean        | Có từ tính; một số dịch vụ hàng không không chấp nhận                                                                                       |
| `is_dangerous_goods`                 | boolean        | Cờ tổng quát cho hàng nguy hiểm cần kiểm tra bổ sung trước khi định tuyến                                                                   |
| `dangerous_goods_code`               | text, nullable | Mã phân loại hàng nguy hiểm nếu có; NULL với hàng thông thường                                                                              |
| `is_active`                          | boolean        | Ngừng bán mà vẫn giữ lịch sử đơn cũ                                                                                                         |

## 20. `admin_divisions`

**Bảng này để làm gì:** danh mục địa giới hành chính Việt Nam (tỉnh → huyện → xã), tự tham
chiếu. Đây là **vế thứ nhất của BUC-51**: chuẩn hoá địa chỉ tự do người dùng nhập về mã chuẩn.

| Trường            | Kiểu | Trường này để làm gì                                                                                                                          |
| ----------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`            | text | Khoá chính — mã theo Tổng cục Thống kê                                                                                                        |
| `type`            | enum | `PROVINCE` / `DISTRICT` / `WARD`                                                                                                              |
| `parent_code`     | text | Mã cấp trên. NULL nếu là tỉnh. Cho phép truy ngược cả cây bằng truy vấn đệ quy                                                                |
| `name`            | text | Tên đầy đủ có dấu, để hiển thị                                                                                                                |
| `name_normalized` | text | Bỏ dấu, viết thường, bỏ tiền tố "Quận/Huyện/Phường". Dùng khớp gần đúng chuỗi tự do — người dùng gõ "q1" hay "Quận 1" đều ra cùng một kết quả |

## 21. `carriers`

**Bảng này để làm gì:** danh mục hãng vận chuyển. **Dùng chung toàn hệ thống, không theo tenant**
— GHTK là GHTK với mọi khách hàng. Super Admin quản lý bảng này (FE-02).

| Trường      | Kiểu    | Trường này để làm gì                                                    |
| ----------- | ------- | ----------------------------------------------------------------------- |
| `code`      | text    | `GHTK` / `GHN` / `VTP`. Adapter trong code chọn theo mã này             |
| `name`      | text    | Tên hiển thị                                                            |
| `logo_url`  | text    | Logo hiển thị trên giao diện quản trị và màn hình giải thích quyết định |
| `is_active` | boolean | Tạm ngừng tích hợp một hãng trên toàn nền tảng                          |

## 21A. `carrier_endpoints`

**Bảng này để làm gì:** cấu hình endpoint API theo từng môi trường của carrier, tránh hardcode
Sandbox và Production trong adapter. Chỉ Super Admin được sửa bảng này; tenant không được nhập
URL tuỳ ý để tránh SSRF.

| Trường        | Kiểu           | Trường này để làm gì                              |
| ------------- | -------------- | ------------------------------------------------- |
| `carrier_id`  | UUID           | Endpoint thuộc hãng nào                           |
| `environment` | enum           | `SANDBOX` / `PRODUCTION`                          |
| `base_url`    | text           | Base URL đã được nền tảng kiểm duyệt              |
| `api_version` | text, nullable | Phiên bản API nếu carrier duy trì nhiều phiên bản |
| `is_active`   | boolean        | Tắt endpoint mà không sửa hoặc xoá cấu hình       |

> `UNIQUE (carrier_id, environment, api_version)`. Adapter chọn endpoint theo `carrier_id` và
> `tenant_carrier_credentials.environment`.

## 22. `carrier_services`

**Bảng này để làm gì:** gói dịch vụ của từng hãng. Một hãng có nhiều gói với giá và hệ số quy
đổi khác nhau, nên không thể gộp vào `carriers`.

| Trường                                           | Kiểu                   | Trường này để làm gì                                                                                                                                                             |
| ------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `carrier_id`                                     | UUID                   | Thuộc hãng nào                                                                                                                                                                   |
| `code`                                           | text                   | `STANDARD` / `EXPRESS`                                                                                                                                                           |
| `name`                                           | text                   |                                                                                                                                                                                  |
| `transport_mode`                                 | enum                   | `ROAD` / `AIR` / `SEA` / `MULTIMODAL`. Dùng kiểm tra hàng có pin, chất lỏng hoặc từ tính                                                                                         |
| `volumetric_divisor`                             | int                    | Hệ số quy đổi thể tích, ví dụ 5000 hoặc 6000. **Mỗi hãng mỗi gói một hệ số khác nhau** — đây là lý do trọng lượng tính cước phải tính riêng cho từng hãng chứ không tính một lần |
| `max_weight_g`                                   | int, nullable          | Giới hạn kỹ thuật của API/dịch vụ; khác với trần áp dụng của một bảng giá                                                                                                        |
| `max_length_cm`, `max_width_cm`, `max_height_cm` | decimal(8,2), nullable | Giới hạn từng chiều của kiện hàng                                                                                                                                                |
| `max_dimension_sum_cm`                           | decimal(8,2), nullable | Giới hạn tổng dài + rộng + cao nếu carrier công bố theo dạng này                                                                                                                 |
| `is_active`                                      | boolean                | Ngừng cung cấp dịch vụ mà vẫn giữ lịch sử vận đơn cũ                                                                                                                             |

> Các giới hạn trên là giới hạn mặc định của dịch vụ. Nếu carrier quy định khác nhau theo tuyến,
> cần mở rộng thành bảng constraint theo vùng thay vì ghi đè các giá trị mặc định này.

## 22A. `standard_shipment_statuses`

**Bảng này để làm gì:** danh mục trạng thái vận đơn chuẩn nội bộ và metadata vòng đời. Tách
`is_terminal` khỏi `carrier_status_mappings` để không lặp cùng một ý nghĩa ở mọi carrier.

| Trường                    | Kiểu    | Trường này để làm gì                                                                           |
| ------------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `code`                    | text    | Khoá chính, ví dụ `CREATED`, `IN_TRANSIT`, `DELIVERED`, `RETURNED`, `CANCELLED`                |
| `name`                    | text    | Tên hiển thị                                                                                   |
| `is_terminal`             | boolean | Trạng thái cuối; tracking poller ngừng quét khi bằng true                                      |
| `triggers_reconciliation` | boolean | Đánh dấu trạng thái cho phép đưa vận đơn vào luồng đối soát; không đồng nghĩa chắc chắn có phí |

> `is_billable` **không** đặt ở đây hay ở bảng mapping. Việc có tính phí phụ thuộc thời điểm lấy
> hàng, loại phí, dịch vụ và hợp đồng; hệ thống xác định từ các mốc vòng đời shipment và xác nhận
> số tiền thực tế qua file đối soát.

## 23. `carrier_status_mappings`

**Bảng này để làm gì:** dịch mã trạng thái riêng của từng hãng sang mã chuẩn nội bộ. Để ở dạng
dữ liệu thay vì `switch/case` trong code, nên **thêm hãng mới không phải deploy lại**.

| Trường            | Kiểu | Trường này để làm gì                                                |
| ----------------- | ---- | ------------------------------------------------------------------- |
| `carrier_id`      | UUID |                                                                     |
| `carrier_code`    | text | Mã trạng thái hãng gửi về, ví dụ GHTK trả `-1`, GHN trả `delivered` |
| `standard_status` | text | FK tới `standard_shipment_statuses.code`                            |

> `UNIQUE (carrier_id, carrier_code)`. Ví dụ GHN `delivered`, GHTK `5` đều có thể map về
> `DELIVERED`; thuộc tính trạng thái cuối chỉ định nghĩa một lần tại bảng trạng thái chuẩn.

## 24. `carrier_location_mappings`

**Bảng này để làm gì:** **vế thứ hai của BUC-51**. Mỗi hãng có hệ mã địa giới riêng — GHN dùng
`district_id` dạng số, GHTK dùng tên tỉnh/huyện dạng chuỗi. Không có bảng này thì **không dựng
được payload tạo vận đơn**, tức là chức năng cốt lõi không chạy.

| Trường                  | Kiểu | Trường này để làm gì                                                                                                                                           |
| ----------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `carrier_id`            | UUID |                                                                                                                                                                |
| `division_code`         | text | Mã chuẩn, trỏ về `admin_divisions.code`                                                                                                                        |
| `carrier_location_code` | text | Mã riêng của hãng cho đúng địa giới đó. Giữ kiểu text vì chứa được cả ID số của GHN lẫn mã/tên chuỗi của carrier khác; không cần JSONB chỉ vì một hãng dùng ID |

> `UNIQUE (carrier_id, division_code)`

## 25. `carrier_blackout_zones`

**Bảng này để làm gì:** vùng hãng không giao tới (FE-20, BUC-45). Khác hoàn toàn với
`warehouse_blackouts`: bên kia là kho ngừng gửi, bên này là hãng không giao được tới nơi nhận.
Rule engine loại hãng khỏi danh sách ứng viên trước cả khi hỏi giá.

| Trường               | Kiểu                  | Trường này để làm gì                                                                       |
| -------------------- | --------------------- | ------------------------------------------------------------------------------------------ |
| `tenant_id`          | UUID                  | NULL = quy tắc áp cho toàn hệ thống. Có giá trị = riêng tenant đó tự khai thêm             |
| `carrier_id`         | UUID                  | Hãng không giao                                                                            |
| `division_code`      | text                  | Địa giới bị cấm                                                                            |
| `reason`             | text                  | Hiển thị trong lý do định tuyến, để người điều phối hiểu vì sao hãng đó bị loại            |
| `is_active`          | boolean               |                                                                                            |
| `start_at`, `end_at` | timestamptz, nullable | Khoảng thời gian blackout. NULL ở cả hai đầu nghĩa là vô thời hạn cho tới khi tắt thủ công |

## 26. `tenant_carrier_credentials`

**Bảng này để làm gì:** hiện thực mô hình **BYOA** — mỗi tenant dùng tài khoản và hợp đồng riêng
với hãng, SmartChain chỉ là lớp điều phối. Đây là bảng nhạy cảm nhất về bảo mật.

| Trường                    | Kiểu                  | Trường này để làm gì                                                                                                                                                       |
| ------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`               | UUID                  |                                                                                                                                                                            |
| `carrier_id`              | UUID                  |                                                                                                                                                                            |
| `name`                    | text                  | Tên gợi nhớ, ví dụ `GHN Miền Bắc` hoặc `GHN VIP Sài Gòn`                                                                                                                   |
| `environment`             | enum                  | `SANDBOX` / `PRODUCTION`; đồng thời quyết định dòng `carrier_endpoints` được sử dụng                                                                                       |
| `auth_type`               | enum                  | `API_TOKEN` / `BASIC` / `OAUTH2` để adapter chọn đúng luồng xác thực                                                                                                       |
| `encrypted_credentials`   | JSONB                 | Mã hoá AES-256-GCM at-rest (BUC-16). Dùng JSONB vì **mỗi hãng cần bộ trường khác nhau** — GHN cần `token` + `shop_id`, GHTK chỉ cần `api_token`. Một cột text đơn không đủ |
| `access_token_expires_at` | timestamptz, nullable | Metadata phục vụ chủ động refresh OAuth2 mà không phải giải mã mọi credential; NULL với token không hết hạn                                                                |
| `masked_preview`          | text                  | Dạng `ghtk_****3f9a`. Tách sẵn phần hiển thị được nên API **không bao giờ phải giải mã chỉ để hiện lên UI** (BR-22)                                                        |
| `status`                  | enum                  | `UNVERIFIED` / `CONNECTED` / `FAILED` — kết quả ping-test (BUC-19)                                                                                                         |
| `last_ping_at`            | timestamptz           | Lần kiểm tra kết nối gần nhất                                                                                                                                              |
| `last_ping_message`       | text                  | Thông báo lỗi nếu ping thất bại, để tenant tự sửa khoá mà không cần hỏi hỗ trợ                                                                                             |

> Bảng đã có khoá chính `id` theo quy ước chung. **Không** đặt `UNIQUE (tenant_id, carrier_id)`:
> một tenant được phép cấu hình nhiều tài khoản của cùng carrier. Có thể đặt `UNIQUE
(tenant_id, carrier_id, environment, name)` với các dòng chưa xoá. Access token và refresh
> token vẫn nằm trong `encrypted_credentials`; chỉ thời điểm hết hạn được đưa ra cột riêng.

## 26A. `warehouse_carrier_credentials`

**Bảng này để làm gì:** gán tài khoản carrier nào được phép dùng cho kho nào. Cần bảng trung gian
vì một doanh nghiệp có thể ký nhiều hợp đồng với cùng carrier và áp dụng mỗi hợp đồng cho một
nhóm kho khác nhau.

| Trường          | Kiểu    | Trường này để làm gì                                                  |
| --------------- | ------- | --------------------------------------------------------------------- |
| `tenant_id`     | UUID    | Dùng cho RLS trực tiếp                                                |
| `warehouse_id`  | UUID    | Kho áp dụng tài khoản                                                 |
| `credential_id` | UUID    | Tài khoản carrier được phép dùng                                      |
| `is_default`    | boolean | Tài khoản mặc định của carrier tại kho khi rule không chỉ định cụ thể |
| `is_active`     | boolean | Tắt liên kết mà không mất lịch sử                                     |

> `UNIQUE (warehouse_id, credential_id)`. Mỗi kho chỉ có tối đa một credential mặc định cho mỗi
> carrier và environment — kiểm tra bằng constraint/trigger dựa trên carrier của credential.

---

# MODULE `inventory` — Tồn kho đa điểm

## 27. `inventory_stocks`

**Bảng này để làm gì:** tồn kho hiện tại của mỗi SKU tại mỗi kho. **Đây là bảng nóng nhất hệ
thống** — mọi đơn đều phải khoá và đọc nó, và là kịch bản System Test #2 (hai đơn tranh nhau
đơn vị hàng cuối cùng).

| Trường                       | Kiểu | Trường này để làm gì                                                                                                       |
| ---------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                  | UUID |                                                                                                                            |
| `warehouse_id`, `product_id` | UUID | `UNIQUE (warehouse_id, product_id)` — mỗi cặp chỉ một dòng                                                                 |
| `on_hand_qty`                | int  | **Tồn vật lý** đang nằm trong kho. `CHECK >= 0`                                                                            |
| `reserved_qty`               | int  | **Đang bị giữ chỗ** cho các đơn chưa tạo vận đơn xong. `CHECK >= 0 AND <= on_hand_qty`                                     |
| `available_qty`              | int  | Cột **sinh tự động**: `GENERATED ALWAYS AS (on_hand_qty - reserved_qty) STORED`. Không bao giờ lệch, kể cả khi code có lỗi |

> Tách ba đại lượng thay vì một `available_qty` là điểm sửa quan trọng. Nếu chỉ có một cột thì
> hoặc mất dấu tồn vật lý, hoặc phải `SUM` bảng giữ chỗ mỗi lần kiểm tra — cả hai đều tệ trên
> đường đi nóng. Khoá bằng `SELECT ... FOR UPDATE SKIP LOCKED` (BUC-30, BUC-31).

## 28. `inventory_reservations`

**Bảng này để làm gì:** từng lượt giữ chỗ cụ thể. Cần bảng riêng chứ không chỉ một con số, vì
phải biết **ai đang giữ** để trả lại đúng khi đơn huỷ hoặc hết hạn.

| Trường                       | Kiểu        | Trường này để làm gì                                                                                                                                        |
| ---------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                  | UUID        |                                                                                                                                                             |
| `fulfillment_order_id`       | UUID        | Đơn con nào đang giữ chỗ này                                                                                                                                |
| `product_id`, `warehouse_id` | UUID        | Giữ SKU nào ở kho nào                                                                                                                                       |
| `qty`                        | int         | Số lượng giữ                                                                                                                                                |
| `status`                     | enum        | `ACTIVE` / `RELEASED` / `CONSUMED` / `EXPIRED`. Phân biệt `RELEASED` (huỷ chủ động) với `EXPIRED` (quá hạn tự nhả) để biết tỷ lệ đơn treo                   |
| `expires_at`                 | timestamptz | Hết hạn sau 30 phút nếu chưa tạo được vận đơn (BR-16). **Chống rò rỉ tồn kho** khi luồng xử lý chết giữa chừng — không có cột này thì hàng bị giữ vĩnh viễn |

## 29. `inventory_transactions`

**Bảng này để làm gì:** sổ cái ghi **mọi** biến động tồn kho, chỉ ghi thêm không sửa. Dùng để đối
chiếu khi số liệu lệch: cộng lại toàn bộ giao dịch phải ra đúng `on_hand_qty` hiện tại.

| Trường                       | Kiểu       | Trường này để làm gì                                                                                      |
| ---------------------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| `tenant_id`                  | UUID       |                                                                                                           |
| `product_id`, `warehouse_id` | UUID       |                                                                                                           |
| `type`                       | enum       | `IN` nhập kho / `OUT` xuất giao / `ADJUST` kiểm kê / `RESERVE` giữ chỗ / `RELEASE` nhả / `RETURN` hoàn    |
| `on_hand_delta`              | int        | Mức thay đổi tồn vật lý. `IN`/`RETURN` thường dương; `OUT` thường âm; `RESERVE`/`RELEASE` bằng 0          |
| `reserved_delta`             | int        | Mức thay đổi tồn giữ chỗ. `RESERVE` dương; `RELEASE` âm; khi xuất hàng đã giữ thì giảm tương ứng          |
| `on_hand_after`              | int        | Snapshot tồn vật lý ngay sau transaction, giúp audit mà không cần cộng lại toàn bộ lịch sử                |
| `reserved_after`             | int        | Snapshot tồn giữ chỗ ngay sau transaction                                                                 |
| `ref_type`, `ref_id`         | text, UUID | Trỏ về nguồn gốc biến động — đơn nào, phiếu kiểm kê nào. Truy ngược được "vì sao tồn giảm 5 lúc 3h chiều" |

> Không dùng một cột `qty` chung vì `RESERVE`/`RELEASE` không làm thay đổi tồn vật lý. Ví dụ:
> `IN = (+10, 0)`, `RESERVE = (0, +2)`, `RELEASE = (0, -2)`, và xuất hai món đã giữ là
> `OUT = (-2, -2)`. Transaction cập nhật `inventory_stocks` và ghi ledger phải nằm trong cùng
> database transaction.

---

# MODULE `rules` — Rule engine định tuyến

## 30. `routing_rules`

**Bảng này để làm gì:** luật IF-THEN do tenant tự cấu hình, quyết định chọn hãng nào và tách đơn
ra sao. Đây là thứ cho phép **đổi logic định tuyến mà không sửa mã nguồn** — mục tiêu nghiên cứu
chính ghi ở Report 1 mục 3.3.2.

| Trường            | Kiểu    | Trường này để làm gì                                                                                                                                                                                 |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`       | UUID    |                                                                                                                                                                                                      |
| `name`            | text    | Tên luật, hiển thị trong trình dựng rule                                                                                                                                                             |
| `condition`       | JSONB   | Vế IF. Dạng cây điều kiện, ví dụ `{"and":[{"field":"weight_g","op":"lt","value":3000}]}`. Dùng JSONB thay vì bảng quan hệ vì cấu trúc điều kiện lồng nhau tuỳ ý, và PostgreSQL đánh index được JSONB |
| `action`          | JSONB   | Vế THEN, ví dụ `{"carrier":"GHN","service":"STANDARD"}`; có thể chỉ định `credential_id` khi tenant muốn chọn đúng một hợp đồng, nếu không hệ thống lấy credential mặc định của kho                  |
| `priority`        | int     | Nhiều luật cùng khớp thì lấy `priority` nhỏ nhất (BR-11). Cho phép kéo-thả sắp xếp ở giao diện (BUC-40)                                                                                              |
| `stop_on_match`   | boolean | Khớp rồi có dừng đánh giá các luật sau không. Cho phép vừa có luật "chặn" vừa có luật "bổ sung" trong cùng một chuỗi                                                                                 |
| `current_version` | int     | Trỏ tới phiên bản đang hiệu lực trong `routing_rule_versions`                                                                                                                                        |
| `is_active`       | boolean | Bật/tắt luật mà không xoá (BUC-38)                                                                                                                                                                   |

## 31. `routing_rule_versions`

**Bảng này để làm gì:** lưu **bản sao nguyên trạng** của luật mỗi lần sửa (BUC-41), để rollback
(BUC-42) và để giải thích quyết định cũ. Lưu snapshot đầy đủ chứ không lưu diff — rollback là
ghi đè, không phải dựng lại.

| Trường       | Kiểu  | Trường này để làm gì                                         |
| ------------ | ----- | ------------------------------------------------------------ |
| `tenant_id`  | UUID  |                                                              |
| `rule_id`    | UUID  | Thuộc luật nào                                               |
| `version`    | int   | Số phiên bản tăng dần. `UNIQUE (rule_id, version)`           |
| `snapshot`   | JSONB | Toàn bộ `condition` + `action` + `priority` tại thời điểm đó |
| `created_by` | UUID  | Ai sửa — cần cho audit                                       |

## 32. `rule_simulation_logs`

**Bảng này để làm gì:** lưu kết quả chạy thử rule trên dữ liệu giả trước khi bật thật (BUC-43,
FE-18). Giữ lại để so sánh giữa các lần thử và để chứng minh khi demo.

| Trường       | Kiểu  | Trường này để làm gì                          |
| ------------ | ----- | --------------------------------------------- |
| `tenant_id`  | UUID  |                                               |
| `rule_id`    | UUID  | Thử luật nào                                  |
| `input`      | JSONB | Đơn hàng giả đưa vào                          |
| `output`     | JSONB | Kết quả: luật nào khớp, chọn hãng nào, vì sao |
| `created_by` | UUID  |                                               |

## 33. `fallback_chains`

**Bảng này để làm gì:** định nghĩa chuỗi hãng dự phòng (FE-21, BUC-46). Cần bảng riêng vì đây là
**danh sách có thứ tự** — `tenant_settings` dạng khoá–giá trị không biểu diễn được.

| Trường       | Kiểu    | Trường này để làm gì                                |
| ------------ | ------- | --------------------------------------------------- |
| `tenant_id`  | UUID    |                                                     |
| `name`       | text    | Tên chuỗi, ví dụ "Chuỗi miền Bắc"                   |
| `is_default` | boolean | Chuỗi dùng khi không luật nào chỉ định chuỗi cụ thể |
| `is_active`  | boolean |                                                     |

## 34. `fallback_chain_items`

**Bảng này để làm gì:** từng mắt xích trong chuỗi, có thứ tự. Khi circuit breaker của hãng đang
mở, `dispatch` đọc bảng này để biết thử hãng nào tiếp theo.

| Trường       | Kiểu | Trường này để làm gì                                 |
| ------------ | ---- | ---------------------------------------------------- |
| `chain_id`   | UUID | Thuộc chuỗi nào                                      |
| `position`   | int  | Thứ tự thử: 1 → 2 → 3. `UNIQUE (chain_id, position)` |
| `carrier_id` | UUID | Hãng ở vị trí này                                    |
| `service_id` | UUID | Gói dịch vụ của hãng đó                              |

---

# MODULE `orders` — Tiếp nhận và tách đơn

## 35. `orders`

**Bảng này để làm gì:** đơn hàng gốc nhận từ ERP, website hoặc sàn. Gọi là "đơn cha" vì có thể
tách thành nhiều đơn con khi hàng nằm rải rác nhiều kho.

| Trường                                                   | Kiểu        | Trường này để làm gì                                                                                                                                                |
| -------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                                              | UUID        |                                                                                                                                                                     |
| `external_order_code`                                    | text        | Mã đơn ở hệ thống nguồn. `UNIQUE (tenant_id, external_order_code)` — **đây là lớp chống trùng thứ hai** sau idempotency key, phòng khi ERP gửi lại mà không kèm key |
| `source_channel`                                         | text        | `ERP` / `WEBSITE` / `SHOPEE`… Dùng thống kê sản lượng theo kênh, và để biết áp quy tắc chuẩn hoá địa chỉ nào                                                        |
| `recipient_name`, `recipient_phone`, `recipient_address` | text        | Thông tin người nhận, đẩy nguyên sang hãng                                                                                                                          |
| `to_province_code`, `to_district_code`, `to_ward_code`   | text        | Địa giới nơi giao sau khi chuẩn hoá. **Bắt buộc đủ ba cấp** — GHN và GHTK đều yêu cầu mã phường/xã khi tạo vận đơn                                                  |
| `address_normalized_at`                                  | timestamptz | NULL = chưa chuẩn hoá được địa chỉ tự do về mã chuẩn, đơn phải vào hàng chờ xử lý tay thay vì fail thẳng                                                            |
| `declared_value`                                         | decimal     | Tổng giá trị hàng, dùng khai báo với hãng và tính phí bảo hiểm                                                                                                      |
| `cod_amount`                                             | decimal     | Số tiền thu hộ. Khi tách đơn, số này được chia theo tỷ trọng giá trị hàng                                                                                           |
| `total_amount`                                           | decimal     | Tổng tiền đơn                                                                                                                                                       |
| `shipping_fee_payer`                                     | enum        | `SENDER` / `RECIPIENT`; cho biết người bán hay người nhận chịu phí vận chuyển                                                                                       |
| `customer_shipping_fee`                                  | decimal     | Phí giao hàng người bán thu từ người mua; tách khỏi cước thực trả carrier và khỏi COD hàng hoá                                                                      |
| `delivery_note`                                          | text        | Ghi chú được phép gửi sang carrier, ví dụ `gọi trước khi giao`                                                                                                      |
| `internal_note`                                          | text        | Ghi chú nội bộ tenant, tuyệt đối không đưa sang payload carrier                                                                                                     |
| `status`                                                 | enum        | Vòng đời đầy đủ từ `RECEIVED` đến `DELIVERED`/`RETURNED`. `PARTIALLY_DELIVERED` dành riêng cho trường hợp đơn tách đôi mà chỉ một đơn con giao thành công (BUC-77)  |

## 36. `order_items`

**Bảng này để làm gì:** dòng hàng của đơn cha. `unit_price` ở đây là dữ liệu đầu vào để tính tỷ
trọng phân bổ COD khi tách đơn.

| Trường       | Kiểu    | Trường này để làm gì                                                            |
| ------------ | ------- | ------------------------------------------------------------------------------- |
| `tenant_id`  | UUID    |                                                                                 |
| `order_id`   | UUID    | Thuộc đơn nào                                                                   |
| `product_id` | UUID    | SKU nào                                                                         |
| `qty`        | int     | Số lượng                                                                        |
| `unit_price` | decimal | Đơn giá tại thời điểm đặt. Lưu lại thay vì tra `products` vì giá có thể đổi sau |

## 37. `fulfillment_orders`

**Bảng này để làm gì:** **đơn con** — phần đơn được xuất từ một kho cụ thể. Một đơn cha sinh N
đơn con khi hàng nằm ở nhiều kho (BUC-53). Mỗi đơn con về sau có đúng một vận đơn.

| Trường                | Kiểu    | Trường này để làm gì                                                                                                                                                              |
| --------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`           | UUID    |                                                                                                                                                                                   |
| `parent_order_id`     | UUID    | Liên kết về đơn gốc (BR-15)                                                                                                                                                       |
| `warehouse_id`        | UUID    | Kho xuất hàng cho đơn con này                                                                                                                                                     |
| `sequence_no`         | int     | Số thứ tự trong đơn cha, dùng sinh mã hiển thị dạng `DH1234-1`, `DH1234-2`                                                                                                        |
| `cod_amount`          | decimal | COD phân bổ riêng cho đơn con (FE-28). **Tổng COD các đơn con phải bằng COD đơn cha** — kiểm tra trong transaction tách đơn                                                       |
| `chargeable_weight_g` | int     | Trọng lượng tính cước đã chốt: lớn hơn giữa trọng lượng thực và trọng lượng quy đổi thể tích. Lưu lại vì mỗi hãng có hệ số quy đổi khác nhau, và cần đối chứng khi khiếu nại cước |
| `status`              | enum    | Vòng đời từ `CREATED` → `STOCK_RESERVED` → `RATED` → `DISPATCHED`, hoặc rẽ sang `ALLOCATION_FAILED` / `DISPATCH_FAILED`                                                           |

## 38. `fulfillment_order_items`

**Bảng này để làm gì:** dòng hàng của đơn con. Tổng số lượng theo SKU của các đơn con phải bằng
đơn cha.

| Trường                 | Kiểu | Trường này để làm gì |
| ---------------------- | ---- | -------------------- |
| `tenant_id`            | UUID |                      |
| `fulfillment_order_id` | UUID |                      |
| `product_id`           | UUID |                      |
| `qty`                  | int  |                      |

## 39. `order_status_history`

**Bảng này để làm gì:** lưu vết mọi lần chuyển trạng thái. Trả lời được "đơn này nằm ở
`MANUAL_REVIEW` từ bao giờ và ai đẩy nó sang đó".

| Trường                     | Kiểu        | Trường này để làm gì                                                                     |
| -------------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| `tenant_id`                | UUID        |                                                                                          |
| `order_id`                 | UUID        |                                                                                          |
| `from_status`, `to_status` | enum        | Chuyển từ đâu sang đâu                                                                   |
| `changed_by`               | UUID        | Người thao tác. **NULL = hệ thống tự chuyển** — phân biệt được can thiệp tay với tự động |
| `reason`                   | text        | Lý do, nhất là khi chuyển sang trạng thái lỗi                                            |
| `changed_at`               | timestamptz |                                                                                          |

## 40. `idempotency_keys`

**Bảng này để làm gì:** chống tạo đơn trùng khi ERP của khách gửi lại cùng một request (BUC-50).
Retry là hành vi bình thường của client, nên hệ thống phải chịu được.

| Trường            | Kiểu        | Trường này để làm gì                                                                                                                |
| ----------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`       | UUID        |                                                                                                                                     |
| `scope`           | text        | Phân vùng khoá theo luồng: `ingest.order`, `webhook.tracking`. Nhờ có cột này, hai luồng dùng trùng chuỗi khoá cũng không đụng nhau |
| `key`             | text        | Khoá client gửi lên. `UNIQUE (tenant_id, scope, key)`                                                                               |
| `response_status` | int         | Mã HTTP của **lần gọi đầu tiên**                                                                                                    |
| `response_body`   | JSONB       | Nội dung phản hồi của lần đầu                                                                                                       |
| `expires_at`      | timestamptz | TTL 7 ngày, sau đó dọn để bảng không phình                                                                                          |

> Hai cột `response_*` là điểm mấu chốt: đúng chuẩn idempotency thì lần gọi lặp phải **trả lại
> đúng kết quả cũ**, không phải báo lỗi trùng. Client gọi lại vẫn nhận được mã đơn như thường.

---

# MODULE `rating` & `dispatch` — Tính cước và tạo vận đơn

## 41. `carrier_zones`

**Bảng này để làm gì:** quy tỉnh gửi–tỉnh nhận về một "vùng giá". Bảng giá không niêm yết theo
từng cặp tỉnh (64×64 = 4096 cặp) mà theo vùng (nội tỉnh / nội vùng / liên vùng).

| Trường                         | Kiểu | Trường này để làm gì                                        |
| ------------------------------ | ---- | ----------------------------------------------------------- |
| `carrier_id`                   | UUID | Mỗi hãng chia vùng khác nhau                                |
| `from_province`, `to_province` | text | Cặp tỉnh. `UNIQUE (carrier_id, from_province, to_province)` |
| `zone`                         | text | Tên vùng giá, khớp với `carrier_rate_cards.zone`            |
| `eta_days`                     | int  | Số ngày giao dự kiến, dùng tính hạn SLA (BUC-80)            |

## 42. `carrier_rate_cards`

**Bảng này để làm gì:** bảng giá cước. Tính được cước **trước khi** gọi hãng, nên vừa nhanh vừa
có `expected_fee` để đối soát về sau.

| Trường          | Kiểu           | Trường này để làm gì                                                                                                                                             |
| --------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `carrier_id`    | UUID           |                                                                                                                                                                  |
| `tenant_id`     | UUID, nullable | **NULL = giá niêm yết chung**; có giá trị = giá hợp đồng riêng của tenant đó. Một bảng phục vụ cả hai; truy vấn ưu tiên giá riêng, không có thì rơi về giá chung |
| `service_id`    | UUID           | Gói dịch vụ áp dụng                                                                                                                                              |
| `zone`          | text           | Vùng giá                                                                                                                                                         |
| `base_weight_g` | int            | Mức trọng lượng của giá khởi điểm, ví dụ 3000g                                                                                                                   |
| `base_price`    | decimal        | Giá cho phần khởi điểm, ví dụ 22.000đ                                                                                                                            |
| `step_weight_g` | int            | Bước tăng, ví dụ 500g                                                                                                                                            |
| `step_price`    | decimal        | Phụ phí mỗi bước, ví dụ 5.000đ                                                                                                                                   |
| `max_weight_g`  | int            | Trần trọng lượng. NULL = không giới hạn                                                                                                                          |
| `effective_at`  | timestamptz    | Ngày bắt đầu hiệu lực                                                                                                                                            |
| `effective_to`  | timestamptz    | NULL = còn hiệu lực. **Không có cột này thì không đóng được bảng giá cũ** khi ký hợp đồng mới, và hai bảng giá sẽ cùng khớp                                      |

> Công thức: `price = base_price + ceil(max(0, weight − base_weight_g) / step_weight_g) × step_price`.
> Mô hình bậc-thang-gia-tăng này thay cho việc liệt kê từng khoảng trọng lượng — nếu liệt kê,
> riêng tới 30kg đã cần 55 dòng cho **mỗi** vùng × dịch vụ × hãng × tenant.

## 43. `rate_quotes`

**Bảng này để làm gì:** lưu báo giá thu được từ từng hãng cho một đơn con (BUC-57 gọi song song
3–5 hãng). Giữ lại để giải thích quyết định và để đánh giá độ ổn định của từng hãng.

| Trường                     | Kiểu    | Trường này để làm gì                                                                                           |
| -------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                | UUID    |                                                                                                                |
| `fulfillment_order_id`     | UUID    | Báo giá cho đơn con nào                                                                                        |
| `carrier_id`, `service_id` | UUID    | Hãng và gói được hỏi giá                                                                                       |
| `quoted_price`             | decimal | Giá nhận được. **NULL nếu hãng không trả lời được**                                                            |
| `is_selected`              | boolean | Hãng nào cuối cùng được chọn                                                                                   |
| `error_code`               | text    | Ghi lại cả lần hỏi giá **thất bại**. Nếu chỉ lưu hãng trả lời được thì không bao giờ biết hãng nào hay timeout |
| `duration_ms`              | int     | Thời gian phản hồi, dùng tính chỉ số và phát hiện hãng chậm dần                                                |

## 44. `dispatch_decisions`

**Bảng này để làm gì:** ghi lại **vì sao** một đơn con chọn hãng đó (FE-29, BUC-66). Đây là bảng
quan trọng nhất cho tính minh bạch của hệ thống.

| Trường                                       | Kiểu | Trường này để làm gì                                                                                                                                                                              |
| -------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                                  | UUID |                                                                                                                                                                                                   |
| `fulfillment_order_id`                       | UUID |                                                                                                                                                                                                   |
| `matched_rule_id`                            | UUID | Luật nào đã khớp                                                                                                                                                                                  |
| `rule_version`                               | int  | **Phiên bản luật tại thời điểm quyết định.** Lưu số phiên bản chứ không trỏ tới luật hiện tại — nhờ vậy câu hỏi "sao đơn tháng trước chọn GHN" vẫn trả lời đúng kể cả khi luật đã bị sửa mười lần |
| `selected_carrier_id`, `selected_service_id` | UUID | Kết quả chọn                                                                                                                                                                                      |
| `selected_credential_id`                     | UUID | Tài khoản/hợp đồng carrier được chọn; cần khi một tenant có nhiều credential của cùng hãng                                                                                                        |
| `decision_reason`                            | text | Diễn giải bằng ngôn ngữ người đọc, hiển thị thẳng lên giao diện                                                                                                                                   |

## 45. `dispatch_attempts`

**Bảng này để làm gì:** ghi từng **lần thử** gọi hãng tạo vận đơn, kể cả lần thất bại và lần
chuyển sang hãng dự phòng. Đây là nguồn dữ liệu **duy nhất** tính được **Fallback Success Rate**
— một trong ba chỉ số đánh giá cam kết ở Report 1 mục 3.2.

| Trường                 | Kiểu    | Trường này để làm gì                                                                                                                                       |
| ---------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`            | UUID    |                                                                                                                                                            |
| `fulfillment_order_id` | UUID    |                                                                                                                                                            |
| `attempt_no`           | int     | Lần thử thứ mấy cho đơn con này                                                                                                                            |
| `carrier_id`           | UUID    | Hãng của lần thử này                                                                                                                                       |
| `credential_id`        | UUID    | Credential thực tế dùng để gọi API, phục vụ audit và điều tra lỗi xác thực                                                                                 |
| `is_fallback`          | boolean | Có phải hãng dự phòng không. **Đây là cột cho ra mẫu số của chỉ số fallback**                                                                              |
| `outcome`              | enum    | `SUCCESS` / `TIMEOUT` / `HTTP_ERROR` / `VALIDATION_ERROR` / `CIRCUIT_OPEN`. Phân biệt được lỗi do hãng, lỗi do dữ liệu, và lần bị chặn bởi circuit breaker |
| `duration_ms`          | int     | Thời gian gọi. Cho ra **Average Response Time**, chỉ số thứ hai                                                                                            |

## 46. `shipments`

**Bảng này để làm gì:** vận đơn thực tế đã tạo bên hãng. Quan hệ 1-1 với đơn con.

| Trường                                         | Kiểu        | Trường này để làm gì                                                                                                                   |
| ---------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                                    | UUID        |                                                                                                                                        |
| `fulfillment_order_id`                         | UUID        | Đơn con tương ứng                                                                                                                      |
| `carrier_id`, `service_id`                     | UUID        | Tạo bằng hãng và gói nào                                                                                                               |
| `credential_id`                                | UUID        | Tài khoản carrier đã tạo vận đơn; giữ lại kể cả khi tenant đổi credential mặc định về sau                                              |
| `tracking_number`                              | text        | Mã vận đơn. `UNIQUE (carrier_id, tracking_number)` — hai hãng khác nhau được phép trùng mã                                             |
| `label_url`                                    | text        | Đường dẫn tem nhãn PDF do hãng trả về                                                                                                  |
| `chargeable_weight_g`                          | int         | Trọng lượng đã dùng để tính cước. **Cần khi khiếu nại**: hãng tính cước theo cân của họ, mình phải chứng minh được mình khai bao nhiêu |
| `shipping_fee`                                 | decimal     | Cước nội bộ tính trước. Trở thành `expected_fee` khi đối soát — đây là cầu nối giữa module dispatch và module reconciliation           |
| `status`                                       | text        | FK tới `standard_shipment_statuses.code`; vòng đời từ `CREATED` đến `DELIVERED` hoặc `RETURNED`                                        |
| `picked_up_at`, `delivered_at`, `cancelled_at` | timestamptz | Mốc thời gian thực tế. Dùng tính thời gian giao trung bình và phát hiện vi phạm SLA (BUC-80, BUC-101)                                  |

---

# MODULE `tracking` — Đồng bộ hành trình

## 47. `tracking_events`

**Bảng này để làm gì:** từng sự kiện trạng thái hãng gửi về qua webhook. Dựng nên timeline hành
trình (BUC-79) và là nguồn cập nhật `shipments.status`.

| Trường              | Kiểu        | Trường này để làm gì                                                                                                                                                                                   |
| ------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tenant_id`         | UUID        |                                                                                                                                                                                                        |
| `shipment_id`       | UUID        | Vận đơn tương ứng                                                                                                                                                                                      |
| `external_event_id` | text        | ID sự kiện do hãng cấp. `UNIQUE (shipment_id, external_event_id)` — **chống trùng khi hãng gửi lại cùng một webhook** (BR-19, BUC-71)                                                                  |
| `event_code`        | text        | Mã trạng thái nguyên bản của hãng, giữ lại để đối chứng                                                                                                                                                |
| `standard_status`   | text        | FK tới `standard_shipment_statuses.code`, **ghi tại thời điểm nhận**. Nếu để tra `carrier_status_mappings` lúc đọc thì sửa bảng mapping sẽ diễn giải lại toàn bộ lịch sử cũ và làm sai báo cáo quá khứ |
| `event_time`        | timestamptz | Thời điểm **hãng ghi nhận**, không phải lúc mình nhận được. Webhook có thể tới lệch thứ tự, nên phải so theo cột này chứ không theo `created_at` (BR-19)                                               |
| `location`          | text        | Nơi xảy ra sự kiện, hiển thị trên timeline                                                                                                                                                             |
| `description`       | text        | Mô tả của hãng, hiển thị nguyên văn cho người dùng                                                                                                                                                     |

> Payload thô đầy đủ lưu ở MongoDB (`tracking_webhook_raw`), không lưu ở PostgreSQL.

---

# MODULE `reconciliation` — Đối soát cước

## 48. `reconciliation_batches`

**Bảng này để làm gì:** một lần tải file quyết toán của hãng lên. Theo dõi tiến độ xử lý stream
cho file hàng chục nghìn dòng (BUC-83).

| Trường           | Kiểu | Trường này để làm gì                                                                         |
| ---------------- | ---- | -------------------------------------------------------------------------------------------- |
| `tenant_id`      | UUID |                                                                                              |
| `carrier_id`     | UUID | Lô này của hãng nào. **Chỉ so khớp trong cùng hãng** (BR-25)                                 |
| `file_path`      | text | Đường dẫn file gốc trên S3, giữ để đối chứng khi tranh chấp                                  |
| `file_name`      | text | Tên file người dùng tải lên, hiển thị lại cho dễ nhận                                        |
| `total_rows`     | int  | Tổng số dòng, biết được sau khi đọc xong lượt đầu                                            |
| `processed_rows` | int  | Đã xử lý bao nhiêu — dùng hiển thị thanh tiến độ % (BUC-88)                                  |
| `status`         | enum | `PROCESSING` / `COMPLETED` / `CANCELLED`. Lô `COMPLETED` bị khoá, không sửa được nữa (BR-27) |
| `uploaded_by`    | UUID | Ai tải lên                                                                                   |

## 49. `reconciliation_records`

**Bảng này để làm gì:** từng dòng trong file đối soát sau khi đã so khớp. Đây là nơi phát hiện
thất thoát cước.

| Trường                         | Kiểu              | Trường này để làm gì                                                                                                                          |
| ------------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`                    | UUID              |                                                                                                                                               |
| `batch_id`                     | UUID              | Thuộc lô nào                                                                                                                                  |
| `row_number`                   | int               | Số dòng trong file gốc. Báo lỗi trỏ đúng dòng, người dùng mở Excel là thấy ngay                                                               |
| `tracking_number`              | text              | Khoá dùng để so khớp với `shipments`                                                                                                          |
| `shipment_id`                  | UUID              | Điền sau khi khớp được. NULL khi `NOT_FOUND`                                                                                                  |
| `expected_fee`                 | decimal           | Lấy từ `shipments.shipping_fee` — cước mình tính trước                                                                                        |
| `actual_fee`                   | decimal           | Lấy từ file hãng gửi — cước hãng thực thu                                                                                                     |
| `fee_difference`               | decimal           | `actual_fee − expected_fee`. Dương = bị thu thừa                                                                                              |
| `expected_cod_amount`          | decimal           | COD SmartChain kỳ vọng carrier phải thu theo đơn/đơn con                                                                                      |
| `actual_collected_cod_amount`  | decimal, nullable | COD carrier báo đã thu từ người nhận                                                                                                          |
| `actual_remitted_cod_amount`   | decimal, nullable | COD carrier thực chuyển lại cho tenant sau kỳ đối soát                                                                                        |
| `cod_difference`               | decimal, nullable | `expected_cod_amount − actual_remitted_cod_amount`. Dương = tenant còn bị thiếu tiền COD; cần giải thích bằng phí hợp lệ hoặc khiếu nại       |
| `expected_chargeable_weight_g` | int               | Trọng lượng tính cước SmartChain đã chốt trên shipment                                                                                        |
| `actual_chargeable_weight_g`   | int, nullable     | Trọng lượng tính cước carrier báo trong file                                                                                                  |
| `weight_difference_g`          | int, nullable     | `actual_chargeable_weight_g − expected_chargeable_weight_g`                                                                                   |
| `match_status`                 | enum              | `AUTO_MATCHED` / `NOT_FOUND`; chỉ mô tả kết quả tự động ban đầu. Trạng thái ghép tay hiệu lực được suy ra từ `reconciliation_match_overrides` |
| `discrepancy_types`            | text[]            | Có thể đồng thời chứa `FEE_OVERCHARGED`, `FEE_UNDERCHARGED`, `COD_SHORT`, `WEIGHT_MISMATCH`; mảng rỗng nghĩa là khớp trong ngưỡng             |
| `raw_data`                     | JSONB             | Toàn bộ dòng dữ liệu gốc đã parse từ Excel/CSV để debug phụ phí và chạy lại logic chuẩn hoá mà không phải đọc lại cả file                     |

> Các trường tiền và trọng lượng quan trọng được tách thành cột để lọc, tổng hợp và đánh index;
> `raw_data` chỉ giữ phần linh hoạt theo từng carrier. Không dùng một `status` duy nhất cho cả
> matching và discrepancy vì một dòng có thể vừa lệch COD, vừa lệch trọng lượng và lệch cước.

## 49A. `reconciliation_match_overrides`

**Bảng này để làm gì:** ghi nhận việc người dùng ghép thủ công một dòng `NOT_FOUND` với shipment
đúng. Tách thành bảng riêng vì batch `COMPLETED` là bất biến; không sửa mất kết quả xử lý tự động
ban đầu và luôn biết ai đã override.

| Trường                     | Kiểu        | Trường này để làm gì                                                 |
| -------------------------- | ----------- | -------------------------------------------------------------------- |
| `tenant_id`                | UUID        | Dùng cho RLS trực tiếp                                               |
| `record_id`                | UUID        | Dòng đối soát bị `NOT_FOUND`                                         |
| `shipment_id`              | UUID        | Shipment được người dùng xác nhận là đúng                            |
| `original_tracking_number` | text        | Snapshot mã trong file để audit kể cả khi dữ liệu nguồn thay đổi     |
| `reason`                   | text        | Lý do ghép tay, ví dụ carrier ghi mã cũ hoặc đơn bị đưa sang kỳ muộn |
| `matched_by`               | UUID        | Người thực hiện                                                      |
| `matched_at`               | timestamptz | Thời điểm thực hiện                                                  |

> Mỗi record chỉ có tối đa một override đang hiệu lực. Nếu cho phép sửa mapping, cần lưu phiên
> bản hoặc thêm `revoked_at`, không update đè lịch sử.

## 50. `dispute_tickets`

**Bảng này để làm gì:** phiếu khiếu nại gom nhiều dòng lệch để làm việc với hãng (BUC-90).

| Trường             | Kiểu        | Trường này để làm gì                                                                                                       |
| ------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`        | UUID        |                                                                                                                            |
| `code`             | text        | Mã hiển thị dạng `DIS-2026-0001`, dùng khi trao đổi với hãng                                                               |
| `carrier_id`       | UUID        | Khiếu nại hãng nào                                                                                                         |
| `status`           | enum        | `OPEN` / `IN_PROGRESS` / `RESOLVED` / `REJECTED` (BUC-92)                                                                  |
| `total_difference` | decimal     | Tổng tiền tranh chấp. **Lưu sẵn** thay vì tính lại — nếu không, mỗi lần mở danh sách BUC-91 phải cộng dồn toàn bộ dòng con |
| `note`             | text        | Diễn biến trao đổi                                                                                                         |
| `created_by`       | UUID        |                                                                                                                            |
| `resolved_at`      | timestamptz | Thời điểm đóng, dùng đo thời gian xử lý trung bình                                                                         |

## 51. `dispute_ticket_items`

**Bảng này để làm gì:** bảng trung gian nối phiếu khiếu nại với các dòng đối soát cụ thể. Nhiều-
nhiều vì một dòng có thể xuất hiện trong phiếu khiếu nại lần hai nếu lần đầu bị từ chối.

| Trường            | Kiểu              | Trường này để làm gì                                                                                       |
| ----------------- | ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `ticket_id`       | UUID              | Khoá chính tổ hợp cùng `record_id`                                                                         |
| `record_id`       | UUID              |                                                                                                            |
| `tenant_id`       | UUID              | Để RLS áp trực tiếp, không phải join                                                                       |
| `item_status`     | enum              | `PENDING` / `ACCEPTED` / `PARTIALLY_ACCEPTED` / `REJECTED`; kết quả claim riêng của từng dòng trong ticket |
| `accepted_amount` | decimal, nullable | Số tiền carrier đồng ý hoàn cho dòng này; NULL khi chưa có kết quả                                         |
| `rejected_amount` | decimal, nullable | Phần carrier từ chối hoàn; NULL khi chưa có kết quả                                                        |
| `resolution_note` | text              | Lý do và nội dung phản hồi của carrier                                                                     |
| `resolved_at`     | timestamptz       | Thời điểm có kết quả cho dòng này                                                                          |

> Không thêm `claim_status` vào `reconciliation_records`. Vòng đời claim thuộc
> `dispute_tickets`; kết quả chi tiết từng dòng thuộc `dispute_ticket_items`, tránh hai nguồn
> trạng thái mâu thuẫn nhau.

---

# MODULE `platform` — Giám sát và thông báo

## 52. `integration_failures`

**Bảng này để làm gì:** bảng tổng hợp lỗi tích hợp 3PL, phục vụ dashboard BUC-98. Giữ ở
PostgreSQL vì cần nhóm và đếm theo hãng và theo thời gian; nội dung JSON đầy đủ nằm ở MongoDB.

| Trường                 | Kiểu           | Trường này để làm gì                                               |
| ---------------------- | -------------- | ------------------------------------------------------------------ |
| `tenant_id`            | UUID           |                                                                    |
| `carrier_id`           | UUID           | Hãng nào lỗi                                                       |
| `error_code`           | text           | Phân loại lỗi để nhóm thống kê                                     |
| `http_status`          | int            | Phân biệt timeout, 429 quá tải, 500 lỗi hãng                       |
| `endpoint`             | text           | Gọi endpoint nào thì lỗi                                           |
| `fulfillment_order_id` | UUID, nullable | Truy ngược về đơn bị ảnh hưởng. NULL nếu lỗi không gắn với đơn nào |
| `occurred_at`          | timestamptz    |                                                                    |

## 53. `job_executions`

**Bảng này để làm gì:** giám sát job BullMQ. Biết job nào chạy lâu, job nào rơi vào dead-letter
queue (BUC-64).

| Trường                      | Kiểu           | Trường này để làm gì                                                     |
| --------------------------- | -------------- | ------------------------------------------------------------------------ |
| `tenant_id`                 | UUID, nullable | NULL với job hệ thống không thuộc tenant nào (ví dụ dọn giữ chỗ hết hạn) |
| `queue_name`                | text           | Ví dụ `q.order.allocate`                                                 |
| `job_id`                    | text           | ID do BullMQ cấp, để đối chiếu với Redis                                 |
| `status`                    | enum           | `RUNNING` / `COMPLETED` / `FAILED` / `DLQ`                               |
| `attempts`                  | int            | Đã thử mấy lần trước khi thành công hoặc bỏ cuộc                         |
| `error`                     | text           | Lỗi lần cuối                                                             |
| `started_at`, `finished_at` | timestamptz    | Hiệu số ra thời gian xử lý                                               |

> Cần chính sách lưu trữ: mỗi đơn sinh nhiều job, 50.000 đơn mock làm bảng này phình rất nhanh.
> Đề xuất xoá bản ghi `COMPLETED` cũ hơn 30 ngày.

## 54. `notification_templates`

**Bảng này để làm gì:** mẫu nội dung thông báo. Tách khỏi lịch sử gửi vì đây là **dữ liệu cấu
hình** — ít dòng, sửa tay, đọc nhiều.

| Trường            | Kiểu           | Trường này để làm gì                                                      |
| ----------------- | -------------- | ------------------------------------------------------------------------- |
| `tenant_id`       | UUID, nullable | NULL = mẫu hệ thống dùng chung; có giá trị = tenant tự sửa nội dung riêng |
| `key`             | text           | Định danh mẫu, ví dụ `order.delivered`                                    |
| `channel`         | text           | Mẫu này dành cho kênh nào                                                 |
| `subject`, `body` | text           | Nội dung có chỗ thay biến                                                 |
| `is_active`       | boolean        |                                                                           |

## 55. `notification_logs`

**Bảng này để làm gì:** lịch sử từng lần gửi thông báo. Tách khỏi template vì đây là **dữ liệu
giao dịch** — rất nhiều dòng, chỉ ghi thêm.

| Trường         | Kiểu        | Trường này để làm gì                                                                                                                                       |
| -------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`    | UUID        |                                                                                                                                                            |
| `channel`      | text        | `EMAIL` / `WEBHOOK_CHAT` / `WEBHOOK_ERP`. **Dùng text chứ không enum cứng** vì kênh là adapter cắm-rút được, thêm kênh mới không nên phải migrate database |
| `template_key` | text        | Dùng mẫu nào                                                                                                                                               |
| `recipient`    | text        | Gửi tới đâu — địa chỉ email hoặc URL webhook                                                                                                               |
| `payload`      | JSONB       | Dữ liệu đã thay vào mẫu, giữ để đối chứng nội dung đã gửi                                                                                                  |
| `status`       | enum        | `PENDING` / `SENT` / `FAILED`                                                                                                                              |
| `error`        | text        |                                                                                                                                                            |
| `attempts`     | int         |                                                                                                                                                            |
| `sent_at`      | timestamptz |                                                                                                                                                            |

---

# HẠ TẦNG — thuộc library `db`

## 56. `outbox_events`

**Bảng này để làm gì:** giải bài toán **dual-write**. Khi tạo vận đơn xong, hệ thống vừa phải ghi
database vừa phải phát sự kiện ra ngoài — nếu làm hai việc rời nhau, một trong hai có thể hỏng
và dữ liệu lệch vĩnh viễn. Outbox ghi sự kiện **trong cùng transaction** với lệnh nghiệp vụ, rồi
một tiến trình riêng đọc bảng này gửi đi. Ghi được là chắc chắn sẽ gửi.

Bảng này thuộc library `db` (`type:infra`) chứ không thuộc module nào, vì `orders`, `inventory`,
`dispatch`, `tracking` đều ghi vào.

| Trường           | Kiểu        | Trường này để làm gì                                                                    |
| ---------------- | ----------- | --------------------------------------------------------------------------------------- |
| `tenant_id`      | UUID        |                                                                                         |
| `aggregate_type` | text        | `order` / `shipment` / `inventory` — loại đối tượng sinh ra sự kiện                     |
| `aggregate_id`   | UUID        | ID của đối tượng đó                                                                     |
| `type`           | text        | Tên sự kiện, ví dụ `shipment.created`. Bên nhận lọc theo cột này                        |
| `payload`        | JSONB       | Nội dung sự kiện                                                                        |
| `status`         | enum        | `PENDING` / `PUBLISHED` / `FAILED`                                                      |
| `attempts`       | int         | Đã thử gửi mấy lần                                                                      |
| `available_at`   | timestamptz | Thời điểm được thử lại — thực hiện backoff. Job chỉ lấy dòng có `available_at <= now()` |
| `published_at`   | timestamptz | Thời điểm gửi thành công                                                                |
| `last_error`     | text        |                                                                                         |

---

# MONGODB — 3 collection

Nguyên tắc phân chia: dữ liệu **ghi nhiều, đọc ít, schema tự do, không cần join** thì để MongoDB;
PostgreSQL chỉ giữ phần cần truy vấn quan hệ.

## M1. `audit_logs`

**Để làm gì:** nhật ký bất biến mọi thao tác ghi (BUC-95, BUC-96). Ghi tự động bằng NestJS
interceptor nên không lập trình viên nào quên được.

Trường: `tenant_id`, `user_id`, `action`, `entity_type`, `entity_id`, `before`, `after`, `ip`,
`user_agent`, `created_at`.

`before` và `after` lưu ảnh chụp trước và sau, nên biết chính xác cột nào đổi từ giá trị nào.

## M2. `carrier_api_logs`

**Để làm gì:** toàn văn JSON request và response mỗi lời gọi 3PL (BUC-97). Đây là bằng chứng khi
tranh chấp với hãng: chứng minh mình đã gửi đúng dữ liệu gì.

Trường: `tenant_id`, `carrier_id`, `endpoint`, `request`, `response`, `http_status`,
`duration_ms`, `created_at`. Đặt TTL index 90 ngày để tự dọn.

## M3. `tracking_webhook_raw`

**Để làm gì:** payload thô của webhook trạng thái **trước khi** chuẩn hoá (BUC-69, BUC-70). Giữ
lại vì khi mapping trạng thái sai, cần dựng lại từ dữ liệu gốc.

Trường: `tenant_id`, `carrier_id`, `shipment_id`, `headers`, `body`, `signature_valid`,
`received_at`.

## Auth session update (SS-338)

Migration `20260906000000_auth_sessions` extends `refresh_tokens` with nullable
`platform_user_id` and `remember_session`. A CHECK requires exactly one owner:
`user_id + tenant_id` or `platform_user_id`. The existing tenant owner stays unchanged.
Only hashes of refresh JWTs are stored. Rotation replaces the hash with a conditional update;
logout sets `revoked_at`, which is checked for access JWTs as well as refreshes.
The RLS policies `auth_email_lookup` and `platform_session_owner` allow narrowly scoped
pre-login identity discovery and platform-owned sessions. Runtime uses transaction-local
`app.login_email` or verified `app.platform_user`; it never uses the migration connection.
Rollback requires stopping new auth traffic and removing platform sessions before restoring
NOT NULL columns. Prefer reverting application code while leaving additive columns in place.

## Password reset confirmation (`user_tokens` pre-auth lookup)

Migration `20260916000000_password_reset_token_lookup` adds `password_reset_token_lookup`, a
narrowly scoped RLS `SELECT` policy on `user_tokens`, mirroring `auth_email_lookup` on `users`.
It matches only `type = 'PASSWORD_RESET'` rows with `used_at IS NULL` and `expires_at > now()`
against the transaction-local `app.reset_token_hash` setting — an already-used or expired token
is invisible at the policy level, not merely rejected after the fact. No pre-auth writes or
access to other columns/tables are granted. Once the owning tenant is resolved, the actual
consume (mark token used, set the new `password_hash`, invalidate other outstanding
`PASSWORD_RESET` tokens, revoke all active `refresh_tokens`) runs inside a `withTenant`
transaction under the existing blanket `tenant_isolation` policy — no schema or policy change
was needed for that part.
