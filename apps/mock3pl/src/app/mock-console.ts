import { MOCK_CONSOLE_FONTS } from './mock-console.fonts';
import { MOCK_CONSOLE_STYLES } from './mock-console.styles';
import { MOCK_CONSOLE_SCRIPT } from './mock-console.script';

const icons = {
  box: '<path d="m3 7 9-4 9 4v10l-9 4-9-4Z"/><path d="m3 7 9 4 9-4M12 11v10M7 5l10 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 8a8 8 0 1 0 1 7M20 3v5h-5"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1"/>',
  sliders:
    '<path d="M4 7h8m4 0h4M4 17h3m4 0h9"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
} as const;
const icon = (name: keyof typeof icons): string =>
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' +
  icons[name] +
  '</svg>';

/** Standalone development console. Credentials stay in memory and never enter browser storage/logs. */
export const MOCK_CONSOLE = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="Không gian vận hành hãng vận chuyển mô phỏng ORCA: kịch bản, shipper, sự cố và cước.">
<title>ORCA · Carrier Lab</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230f766e'/%3E%3Ccircle cx='16' cy='16' r='8' fill='none' stroke='white' stroke-width='4'/%3E%3C/svg%3E">
<style>${MOCK_CONSOLE_FONTS}${MOCK_CONSOLE_STYLES}</style></head><body>
<a href="#main" class="skip">Đến nội dung chính</a>
<header class="topbar"><a class="brand" href="/mock3pl/console" aria-label="ORCA Carrier Lab"><span class="brand-mark" aria-hidden="true">o</span>ORCA<span class="brand-divider"></span><span class="lab-name">Carrier Lab</span></a><div class="header-links"><a href="/mock3pl/docs" target="_blank" rel="noopener">Tài liệu API ↗</a><span class="env-tag"><span class="env-dot"></span>MÔ PHỎNG</span></div></header>
<main class="shell" id="main">
<div class="page-heading"><div><div class="eyebrow">ORCA / CARRIER LAB</div><h1>Mô phỏng vận chuyển</h1><p>Điều phối từng kiện hàng. Thử kịch bản giao lại, hàng hoàn và chênh lệch cước trong cùng một không gian.</p></div><div class="heading-actions"><button id="export-csv" title="Xuất các kiện đã giao hoặc đã hoàn của hãng đang chọn" class="btn" data-network disabled>${icon('download')}Xuất CSV v1</button><button id="create-demo" class="btn primary" data-network disabled>${icon('plus')}Tạo 5 kiện mẫu</button></div></div>
<section aria-label="Kết nối scenario"><div class="connection" id="connection-fields">
<label class="field">Token điều khiển<input id="token" type="password" required autocomplete="off" placeholder="Nhập token để kết nối"></label>
<label class="field">Scenario<input id="scenario" value="review" pattern="[a-zA-Z0-9_-]{1,64}" maxlength="64" required spellcheck="false"></label>
<label class="field">Hãng vận chuyển<select id="carrier"><option value="GHN">GHN</option><option value="GHTK">GHTK</option><option value="VIETTEL_POST">Viettel Post</option></select></label>
<button id="connect" class="btn primary" data-network><span class="busy-indicator" aria-hidden="true"></span><span id="connect-label">Kết nối scenario</span>${icon('arrow')}</button>
</div><div class="connection-bottom"><span id="connection-state" class="connection-state"><span class="state-dot"></span><span id="connection-text">Chưa kết nối</span></span><div class="connection-options"><button type="button" class="connection-toggle" id="toggle-connection" aria-expanded="true" aria-controls="connection-fields" hidden>Thay đổi kết nối</button><span id="last-updated">Dữ liệu được tải khi kết nối hoặc làm mới.</span></div></div></section>
<div class="tabs" role="tablist" aria-label="Không gian Carrier Lab"><button class="tab" id="tab-operations" role="tab" aria-selected="true" aria-controls="panel-operations" data-tab="operations">${icon('list')}Vận hành<span class="tab-count" id="tab-parcel-count">—</span></button><button class="tab" id="tab-profile" role="tab" aria-selected="false" aria-controls="panel-profile" tabindex="-1" data-tab="profile">${icon('sliders')}Kịch bản & bảng cước</button><button class="tab" id="tab-journal" role="tab" aria-selected="false" aria-controls="panel-journal" tabindex="-1" data-tab="journal">${icon('activity')}Nhật ký<span class="tab-count" id="tab-log-count">0</span></button></div>
<section id="panel-operations" role="tabpanel" aria-labelledby="tab-operations">
<div class="metrics" aria-label="Tổng quan vận đơn đã tải">
<div class="metric"><div class="metric-label">Vận đơn mô phỏng</div><div id="metric-total" class="metric-value">—</div><div class="metric-note">Trong hãng và scenario đang chọn</div></div>
<div class="metric"><div class="metric-label">Đang vận chuyển</div><div id="metric-moving" class="metric-value">—</div><div class="metric-note">Đã lấy hàng, đang giao hoặc giao lại</div></div>
<div class="metric"><div class="metric-label">Giao thành công</div><div id="metric-delivered" class="metric-value teal">—</div><div class="metric-note">Đã ghi nhận tại hãng mô phỏng</div></div>
<div class="metric"><div class="metric-label">Cần theo dõi</div><div id="metric-attention" class="metric-value amber">—</div><div class="metric-note">Sự cố, cân lại, COD thiếu hoặc hoàn</div></div>
</div>
<div class="workspace"><section class="panel" aria-labelledby="shipments-title"><div class="panel-heading"><div><h2 id="shipments-title">Danh sách vận đơn</h2><p>Chọn một kiện để xem chi tiết và điều khiển hành trình.</p></div><button id="refresh-shipments" class="btn small-btn" data-network disabled>${icon('refresh')}Làm mới</button></div>
<div class="table-tools"><label class="search">${icon('search')}<span class="visually-hidden">Tìm vận đơn hoặc kịch bản</span><input id="parcel-search" type="search" placeholder="Tìm mã vận đơn, kịch bản…" autocomplete="off"></label><label class="filter"><span class="visually-hidden">Lọc trạng thái</span><select id="status-filter"><option value="all">Mọi trạng thái</option><option value="moving">Đang vận chuyển</option><option value="delivered">Đã giao</option><option value="attention">Cần theo dõi</option><option value="returned">Hàng hoàn</option></select></label></div>
<div class="table-wrap" id="parcel-table-wrap" hidden><table aria-label="Vận đơn mô phỏng"><thead><tr><th scope="col">Vận đơn / kịch bản</th><th scope="col">Trạng thái</th><th scope="col">Hub / shipper</th><th scope="col">Khối lượng / cước</th><th scope="col"><span class="visually-hidden">Chi tiết</span></th></tr></thead><tbody id="shipment-rows"></tbody></table></div>
<div class="empty" id="parcel-empty"><div class="empty-icon">${icon('box')}</div><h3 id="empty-title">Sẵn sàng cho một hành trình mới</h3><p id="empty-description">Nhập token và kết nối scenario để tải vận đơn. Bạn có thể tạo 5 kiện mẫu để bắt đầu.</p></div>
<div class="table-footer"><span id="control-status" role="status">Chưa tải dữ liệu.</span><span>Hiển thị trong 100 kiện mới nhất của scenario</span></div></section>
<aside id="inspector" class="panel inspector" aria-labelledby="inspector-title"><div class="inspector-heading"><div class="inspector-kicker">ĐIỀU KHIỂN KIỆN HÀNG</div><h2 id="inspector-title" tabindex="-1">Chưa chọn vận đơn</h2><span id="inspector-badge" class="status" hidden></span></div>
<div id="inspector-empty" class="inspector-empty">${icon('box')}<h3>Chi tiết ở ngay đây</h3><p>Chọn một vận đơn trong danh sách để xem hub, shipper và bước tiếp theo.</p></div>
<div class="inspector-body" id="inspector-body" hidden><dl id="parcel-data" class="parcel-data"></dl><div class="operation-controls"><div class="control-actions"><button id="next-step" class="btn primary" data-network>${icon('arrow')}Bước tiếp theo</button><button id="fast-forward" class="btn" data-network>Tua hết</button></div><div class="control-secondary"><button id="pause-parcel" class="btn ghost" data-network>${icon('pause')}<span id="pause-label">Tạm dừng timer</span></button><span id="timer-state" class="small muted"></span></div><p class="control-hint" id="control-hint">Thao tác tay tiếp quản kiện. Các bước timer còn chờ được hủy; tiếp tục bằng Bước tiếp hoặc Tua hết.</p>
<form id="event-form" class="event-form"><h3>Phát sự kiện tùy chọn</h3><label class="field">Sự kiện<select id="event-code" required></select></label>
<label class="field" id="reason-field" hidden>Lý do<select id="event-reason"><option value="">Chọn lý do</option><option value="CUSTOMER_UNREACHABLE">Không liên lạc được người nhận</option><option value="WRONG_ADDRESS">Sai địa chỉ</option><option value="CUSTOMER_REFUSED">Người nhận từ chối</option><option value="CUSTOMER_RESCHEDULE">Người nhận hẹn lại</option><option value="FORCE_MAJEURE">Bất khả kháng</option><option value="DAMAGED_IN_TRANSIT">Hỏng trong vận chuyển</option><option value="PARCEL_LOST">Thất lạc kiện hàng</option></select></label>
<label class="field" id="weight-field" hidden>Khối lượng cân thực (gram)<input id="event-weight" type="number" min="1" max="2000000" value="1500"></label>
<label class="field" id="cod-field" hidden>COD thực thu (VND)<input id="event-cod" inputmode="numeric" pattern="[0-9]{1,14}" value="90000"></label>
<div class="two-fields"><label class="field">Shipper<select id="event-courier"><option value="">Tự gán</option></select></label><label class="field">Hub<select id="event-hub"><option value="">Theo bước</option></select></label></div>
<button id="emit-event" class="btn" type="submit" data-network>Phát sự kiện</button><p class="field-help">Sự kiện được xếp hàng để gửi callback. HTTP 202 không xác nhận ORCA đã áp dụng.</p></form></div></div></aside></div>
<p class="note-bar">${icon('info')}Mỗi thao tác giữ nguyên 8 trạng thái chuẩn của ORCA. Nhãn và thông tin shipper trong không gian này là dữ liệu mô phỏng.</p>
</section>
<section id="panel-profile" role="tabpanel" aria-labelledby="tab-profile" hidden><div class="profile-top"><div><h2>Kịch bản & bảng cước</h2><p>Cấu hình cho hãng trong scenario đang chọn.</p></div><button id="load" class="btn" data-network disabled>${icon('refresh')}Đọc cấu hình</button></div><form id="profile" class="panel">
<section class="settings-section"><div class="settings-description"><h3>Kịch bản vận chuyển</h3><p>Chọn kịch bản cố định hoặc dùng tỉ trọng. Seed giúp tái lập kết quả khi trình bày.</p></div><div class="settings-grid"><label class="field">Kịch bản<select name="scenarioCode"><option>AUTO</option><option>HAPPY</option><option>FAIL_THEN_OK</option><option>RETURN_3_FAILS</option><option>REFUSED</option><option>DELAYED</option><option>LOST</option><option>DAMAGED</option><option>REWEIGH</option><option>COD_SHORT</option><option>ADDRESS_CHANGE</option></select></label>
<label class="field span-3">Tỉ trọng kịch bản<input name="scenarioMix" value="HAPPY:7,FAIL_THEN_OK:1,REWEIGH:1,RETURN_3_FAILS:1" maxlength="500"></label>
<label class="field">Seed<input name="seed" type="number" min="1" max="2147483647" value="1" required></label>
<label class="field">Tỷ lệ hoàn (0–1)<input name="returnRate" type="number" min="0" max="1" step="0.01" value="0" required></label>
<label class="field">Khoảng tracking (ms)<input name="trackingIntervalMs" type="number" min="100" max="60000" value="1000" required></label></div></section>
<section class="settings-section"><div class="settings-description"><h3>Mô phỏng sự cố kết nối</h3><p>Tỷ lệ từ 0 đến 1. Tổng tỷ lệ lỗi và timeout không được lớn hơn 1.</p></div><div class="settings-grid"><label class="field">Tỷ lệ lỗi (0–1)<input name="errorRate" type="number" min="0" max="1" step="0.01" value="0" required></label>
<label class="field">Tỷ lệ timeout (0–1)<input name="timeoutRate" type="number" min="0" max="1" step="0.01" value="0" required></label>
<label class="field">Timeout<select name="timeoutStage"><option value="BEFORE_COMMIT">Trước khi tạo nhãn</option><option value="AFTER_COMMIT">Sau khi tạo nhãn</option></select></label>
<label class="field">Độ trễ (ms)<input name="latencyMs" type="number" min="0" max="60000" value="0" required></label>
<label class="field">Thời gian timeout (ms)<input name="timeoutMs" type="number" min="1" max="60000" value="15000" required></label></div></section>
<section class="settings-section"><div class="settings-description"><h3>Bảng cước mua mô phỏng</h3><p>Tính theo vùng, trọng lượng thực / thể tích và COD. Giá booking của kiện đã tạo được giữ nguyên.</p></div><div class="settings-grid"><label class="field">Cước nội tỉnh (VND)<input name="shippingFeeVnd" type="number" min="0" max="99999999999999" value="19000" required></label>
<label class="field">Cước nội miền (VND)<input name="intraRegionFeeVnd" type="number" min="0" max="99999999999999" value="25000" required></label>
<label class="field">Cước liên miền (VND)<input name="interRegionFeeVnd" type="number" min="0" max="99999999999999" value="35000" required></label>
<label class="field">Cước mỗi bậc thêm (VND)<input name="additionalWeightFeeVnd" type="number" min="0" max="99999999999999" value="2500" required></label>
<label class="field">Khối lượng cơ bản (g)<input name="includedWeightG" type="number" min="1" max="2000000" value="1000" required></label>
<label class="field">Bậc khối lượng (g)<input name="weightStepG" type="number" min="1" max="2000000" value="500" required></label>
<label class="field">Phí COD (basis points, 100 = 1%)<input name="codFeeBasisPoints" type="number" min="0" max="10000" value="0" required></label>
<label class="field">Phí mua hoàn (VND)<input name="returnFeeVnd" inputmode="numeric" pattern="[0-9]{1,14}" value="10000" required></label>
<label class="field">Phụ phí đổi địa chỉ (VND)<input name="addressChangeFeeVnd" value="5000" inputmode="numeric" pattern="[0-9]{1,14}"></label></div></section>
<section class="settings-section"><div class="settings-description"><h3>Phân vùng tỉnh thành</h3><p>Tên tỉnh phân cách bằng dấu phẩy. Tỉnh chưa được khai báo sẽ được tính theo tuyến liên miền.</p></div><div class="settings-grid"><label class="field span-3">Miền Bắc (tỉnh, phân cách dấu phẩy)<input name="northProvinces" maxlength="2000" value="Hà Nội,Hải Phòng,Quảng Ninh"></label>
<label class="field span-3">Miền Trung<input name="centralProvinces" maxlength="2000" value="Đà Nẵng,Huế,Khánh Hòa"></label>
<label class="field span-3">Miền Nam<input name="southProvinces" maxlength="2000" value="Hồ Chí Minh,Đồng Nai,Cần Thơ"></label></div></section>
<div class="profile-actions"><p>Bảng cước được dùng khi tạo kiện mới. Thay đổi không ghi đè giá booking.</p><button class="btn primary" type="submit" id="save-profile" data-network disabled>Áp dụng cấu hình</button></div></form></section>
<section id="panel-journal" role="tabpanel" aria-labelledby="tab-journal" hidden><div class="panel log-panel"><div class="panel-heading"><div><h2>Nhật ký phiên làm việc</h2><p>Tối đa 100 request gần nhất trong tab này. Không lưu token.</p></div><button id="counters" class="btn" data-network disabled>${icon('refresh')}Đọc bộ đếm</button></div><p id="request-counters" class="request-counters" hidden></p><div class="table-wrap" id="log-table-wrap" hidden><table class="log-table" aria-label="Nhật ký thao tác"><thead><tr><th>Thời gian</th><th>Thao tác</th><th>HTTP</th><th>Chi tiết</th></tr></thead><tbody id="log-rows"></tbody></table></div><div class="empty" id="log-empty"><div class="empty-icon">${icon('activity')}</div><h3>Chưa có thao tác nào</h3><p>Các phản hồi từ hãng mô phỏng sẽ xuất hiện tại đây sau khi kết nối.</p></div></div></section>
<footer class="footer"><span>ORCA Carrier Lab · Chỉ dùng cho phát triển và kiểm thử</span><div class="footer-links"><button id="reset" class="btn ghost small-btn" data-network disabled>Reset scenario</button><a href="/mock3pl/docs" target="_blank" rel="noopener">API reference ↗</a></div></footer>
</main><div id="toast" class="toast" role="status" aria-live="polite" hidden><span class="toast-text" id="toast-text"></span><button id="dismiss-toast" aria-label="Đóng thông báo">${icon('x')}</button></div>
<dialog id="reset-dialog" aria-labelledby="reset-title" aria-describedby="reset-description"><h2 id="reset-title">Reset scenario?</h2><p id="reset-description"></p><div class="dialog-actions"><button class="btn" id="cancel-reset" autofocus>Giữ dữ liệu</button><button class="btn danger" id="confirm-reset">Xóa dữ liệu mô phỏng</button></div></dialog>
<script>${MOCK_CONSOLE_SCRIPT}</script></body></html>`;
