# SMARTCHAIN (ORCA) — TÀI LIỆU THUẬT TOÁN PHÂN BỔ ĐA KHO & CẢNH BÁO TỒN KHO THẤP

**Mã Task**: `SS-1004` (Subtasks: `SS-1005` đến `SS-1011`)  
**Use Cases liên quan**: `UC-144`, `UC-145`, `UC-146`  
**Quy tắc nghiệp vụ**: `BR-55` (Warehouse Split Suggestion), `BR-56` (Low-Stock Alert)  
**Phiên bản mô hình**: `30_DAY_VELOCITY_BASELINE`

---

## I. TỔNG QUAN BÀI TOÁN NGHIỆP VỤ

Trong mô hình hoàn tất đơn hàng đa kho (Multi-node Fulfillment), Seller phân tán hàng hóa lưu kho tại nhiều vùng miền (Hà Nội, Đà Nẵng, TP.HCM) để tối ưu thời gian giao hàng và chi phí vận chuyển. Tuy nhiên, Seller luôn phải đối mặt với 2 rủi ro lớn:

1. **Rủi ro cháy hàng (Stock-out)**: Hàng tại một kho bán hết nhưng không được cảnh báo sớm, dẫn đến đơn hàng bị trễ SLA hoặc buộc phải điều chuyển liên vùng với phí vận chuyển cao.
2. **Rủi ro quá date / hết hạn sử dụng (Expired Stock)**: Nhập hàng quá nhiều vào kho có sức mua yếu khiến hàng lưu kho quá lâu, cận date hoặc hết date buộc phải tiêu hủy.

Hệ thống ORCA giải quyết triệt để 2 vấn đề này bằng bộ đôi giải pháp:

- **Cảnh báo tồn kho thấp (Low-Stock Alert)**: Tính toán số ngày bán còn lại dựa trên tốc độ tiêu thụ 30 ngày và chủ động kích hoạt cảnh báo sớm.
- **Thuật toán gợi ý chia kho thông minh (Warehouse Split Suggestion)**: Phân bổ hàng theo tỷ lệ sức mua vùng miền, đồng thời áp **trần hạn sử dụng (Shelf-Life Cap)** để loại bỏ hoàn toàn nguy cơ quá hạn.

---

## II. CHI TIẾT CÁC CÔNG THỨC VÀ THUẬT TOÁN

### 1. Tốc độ bán hàng ngày (Daily Sales Velocity - $v_i$)

Tốc độ bán được đo lường bằng tổng số lượng sản phẩm xuất kho thành công của SKU đó tại kho $i$ trong 30 ngày gần nhất:

$$v_i = \frac{\sum_{t=1}^{30} \text{QuantitySold}_{i, t}}{30} \quad (\text{đơn vị: sản phẩm/ngày})$$

#### Xử lý trường hợp SKU mới (Chưa có lịch sử bán 30 ngày):

Khi SKU mới tạo hoặc chưa phát sinh đơn bán trong 30 ngày qua (`hasSufficientHistory = false`), hệ thống không để $v = 0$ mà tự động kích hoạt **Tỷ lệ phân bổ vùng miền cơ sở (Configured Regional Baseline)**:

- **Miền Bắc (NORTH)**: $45\%$ ($0.45$)
- **Miền Nam (SOUTH)**: $40\%$ ($0.40$)
- **Miền Trung (CENTRAL)**: $15\%$ ($0.15$)

Tỷ lệ này được chia đều cho các kho đang hoạt động thuộc từng vùng miền.

---

### 2. Số ngày bán còn lại (Days of Cover - $DOC$)

$$DOC_i = \frac{\text{AvailableStock}_i}{v_i} \quad (\text{đơn vị: ngày})$$

- $\text{AvailableStock}_i$: Tồn kho vật lý khả dụng hiện tại (không bao gồm số lượng đang bị giữ chỗ bởi các đơn hàng chưa xuất).
- $DOC_i$: Cho biết nếu giữ nguyên tốc độ bán hiện tại, kho $i$ sẽ **trụ được bao nhiêu ngày nữa thì hết sạch hàng**.

---

### 3. Điều kiện Cảnh báo tồn kho thấp (Low-Stock Alert)

Mỗi Seller cấu hình 2 tham số lead-time:

- $\text{transitDays}$: Thời gian hàng vận chuyển từ nhà máy/xưởng của Seller đến kho (mặc định: $2\text{ ngày}$).
- $\text{bufferDays}$: Số ngày tồn kho an toàn dự phòng rủi ro trễ chuyến/tắc biên (mặc định: $5\text{ ngày}$).

$$\text{Ngưỡng an toàn tối thiểu } (T_{\min}) = \text{transitDays} + \text{bufferDays} = 2 + 5 = 7\text{ ngày}$$

#### Phân cấp mức độ khẩn cấp (Urgency):

- **Khẩn cấp (CRITICAL - Màu đỏ)**: Khi $DOC_i \le 3\text{ ngày}$ hoặc $\text{AvailableStock}_i = 0$ (đã hết hàng hoặc sắp cạn kiệt trong 72 giờ).
- **Cảnh báo (WARNING - Màu vàng)**: Khi $3 < DOC_i < T_{\min}$ (tồn kho dưới 7 ngày, Seller cần chuẩn bị hàng để gửi).

#### Cơ chế chống spam thông báo (Consolidation Rule - BR-56):

Hệ thống quét định kỳ hàng ngày nhưng khống chế tối đa **1 thông báo/seller/ngày** bằng khóa khử trùng lặp (Dedup Key):
$$\text{DedupKey} = \text{low\_stock}:\{\text{tenantId}\}:\{\text{businessDate}\}$$
Dữ liệu cảnh báo được lưu vào bảng `inventory_alerts` và bắn sự kiện `stock.low` qua Transactional Outbox.

---

### 4. Gợi ý số lượng nhập thêm (Suggested Replenishment - $R_i$)

Để đảm bảo kho có đủ hàng trong suốt chu kỳ bán hàng tiếp theo:

$$\text{Chu kỳ mục tiêu } (T_{\text{target}}) = \text{transitDays} + \text{bufferDays} + \text{replenishCycleDays} = 2 + 5 + 15 = 22\text{ ngày}$$

$$\text{Số lượng cần có } (Q_{\text{needed}, i}) = \lceil v_i \times T_{\text{target}} \rceil$$

$$R_i = \max\Big(0, Q_{\text{needed}, i} - \text{AvailableStock}_i\Big)$$

---

### 5. Thuật toán Phân bổ kho khi nhập hàng & Khống chế Trần Hạn Sử Dụng (Shelf-Life Cap - BR-55)

Khi Seller lập kế hoạch nhập một lô hàng lớn với tổng số lượng $Q$ và hạn sử dụng còn lại $d$ ngày:

#### Bước 1: Tính tỷ trọng phân bổ ban đầu theo tốc độ bán

$$s_i = \frac{v_i}{\sum_{k} v_k}$$
$$q_i^{\text{init}} = \text{round}(Q \times s_i)$$

#### Bước 2: Kiểm tra trần Hạn Sử Dụng (Shelf-Life Demand Cap)

Trong $d$ ngày còn lại của hạn dùng, kho $i$ chỉ có thể bán tối đa:
$$M_i = \lfloor v_i \times d \rfloor$$

- **Nếu $q_i^{\text{init}} > M_i$ (Nguy cơ hết hạn - Quá tải)**:
  - Khống chế lượng hàng phân bổ: $q_i = M_i$.
  - Tính lượng dư thừa: $\Delta_i = q_i^{\text{init}} - M_i$.
  - Đánh dấu cờ `shelfLifeCapApplied = true`.
- **Nếu $q_i^{\text{init}} \le M_i$**:
  - Giữ nguyên $q_i = q_i^{\text{init}}$, `shelfLifeCapApplied = false`.

#### Bước 3: Tái phân phối lượng dư thừa (Redistribute Excess)

Tổng số lượng hàng dư thừa từ các kho chạm trần:
$$\Delta_{\text{total}} = \sum \Delta_i$$

Hệ thống tự động phân phối lại $\Delta_{\text{total}}$ cho các kho **chưa chạm trần**, tỷ lệ thuận với tốc độ bán $v_k$ của những kho đó.

#### Bước 4: Bảo toàn tuyệt đối số lượng nhập (Exact Quantity Conservation)

Bù trừ sai số làm tròn số nguyên để đảm bảo:
$$\sum_{i} q_i = Q \quad (\text{Chính xác 100\% tổng số lượng Seller khai báo})$$

---

## III. VÍ DỤ MINH HỌA THỰC TẾ BẰNG SỐ

### Dữ liệu giả định:

Seller chuẩn bị nhập $Q = 1.000\text{ hộp Trà xanh}$, hạn sử dụng còn lại là $d = 22\text{ ngày}$.  
Hệ thống ghi nhận tốc độ bán 30 ngày tại 3 kho:

- **Kho HCM (`QA-HCM`)**: $v_{\text{HCM}} = 20.0\text{ hộp/ngày}$
- **Kho Hà Nội (`QA-HN`)**: $v_{\text{HN}} = 10.0\text{ hộp/ngày}$
- **Kho Đà Nẵng (`QA-DN`)**: $v_{\text{DN}} = 3.3\text{ hộp/ngày}$
- Tổng tốc độ bán toàn hệ thống: $V = 20.0 + 10.0 + 3.3 = 33.3\text{ hộp/ngày}$.

### Thực hiện thuật toán:

1. **Tỷ trọng ban đầu ($s_i$)**:
   - $s_{\text{HCM}} = 20.0 / 33.3 \approx 60.06\%$ $\to q_{\text{HCM}}^{\text{init}} = 601\text{ hộp}$.
   - $s_{\text{HN}} = 10.0 / 33.3 \approx 30.03\%$ $\to q_{\text{HN}}^{\text{init}} = 300\text{ hộp}$.
   - $s_{\text{DN}} = 3.3 / 33.3 \approx 9.91\%$ $\to q_{\text{DN}}^{\text{init}} = 99\text{ hộp}$.

2. **Kiểm tra trần Hạn Sử Dụng ($M_i = \lfloor v_i \times 22 \rfloor$)**:
   - **Kho HCM**: $M_{\text{HCM}} = \lfloor 20 \times 22 \rfloor = 440\text{ hộp}$? _(Ở đây giả sử $d=22$, $M_{\text{HCM}}=440$)\_.
   - **Kho Đà Nẵng**: $M_{\text{DN}} = \lfloor 3.3 \times 22 \rfloor = \mathbf{72\text{ hộp}}$.
     - Lượng dự kiến ban đầu: $99\text{ hộp} > 72\text{ hộp}$ $\implies$ **Bị quá tải hạn dùng!**
     - Áp trần kho Đà Nẵng: $q_{\text{DN}} = 72\text{ hộp}$.
     - Lượng dư thừa phát sinh: $\Delta_{\text{DN}} = 99 - 72 = 27\text{ hộp}$.

3. **Tái phân phối**:
   - Phần dư thừa $27\text{ hộp}$ được chuyển sang bổ sung cho các kho bán nhanh hơn (Hà Nội & HCM).
   - Đảm bảo: Kho Đà Nẵng **không bị ế hàng quá hạn**, và **tổng hàng nhập vẫn đủ đúng 1.000 hộp**.

---

## IV. BẢNG CONTRACT API HỆ THỐNG

### 1. `GET /v1/inventory/stocks/running-low`

- **Quyền**: `inventory.read` (Dành cho `SELLER_OWNER`, `SELLER_STAFF`).
- **Phản hồi**: Mảng danh sách các SKU đang có $DOC < 7\text{ ngày}$.
- **Cấu trúc trường**:
  - `productId`, `sku`, `productName`
  - `warehouseId`, `warehouseCode`, `warehouseName`
  - `availableStock`: Tồn kho khả dụng
  - `dailyVelocity`: Tốc độ bán trung bình/ngày (30 ngày)
  - `daysOfCover`: Số ngày bán còn lại
  - `suggestedReplenishment`: Số lượng gợi ý nhập thêm
  - `urgency`: `'CRITICAL'` hoặc `'WARNING'`

### 2. `GET /v1/asns/allocation-suggestion`

- **Quyền**: `asn.create` (Dành cho `SELLER_OWNER`, `SELLER_STAFF`).
- **Tham số Query**:
  - `productId` (UUID)
  - `totalQuantity` (Số nguyên $> 0$)
  - `shelfLifeDays` (Số ngày hạn dùng còn lại, tùy chọn)
- **Phản hồi**:
  - `allocations`: Mảng phân bổ cho từng kho gồm `suggestedQuantity`, `percentage`, `shelfLifeCapApplied`, `maxHoldableQuantity`.
  - `hasSufficientHistory`: `true` nếu có lịch sử bán 30 ngày, `false` nếu dùng baseline vùng miền mặc định.
