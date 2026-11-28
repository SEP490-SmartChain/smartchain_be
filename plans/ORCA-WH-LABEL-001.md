# ORCA-WH-LABEL-001 · In tem khi cất hàng và quét khi soạn hàng

**Trạng thái** Đang triển khai · **Cập nhật** 28/11/2026, giờ Việt Nam · **Dự án** ORCA (University)

**Owner** Codex Master giữ hợp đồng, tích hợp và nghiệm thu. Phân công bên dưới có hiệu lực sau khi duyệt.

| Repo                       | Checkout và mốc đối chiếu                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend `smartchain_be`    | `develop` tại `b954ad4c`. Checkout có thay đổi chưa commit ở dispatch, allocation integration, kế hoạch khác và SQL vận hành. Kiểm tra diff gốc trước khi chỉnh file trùng. |
| Web `smartchain_fe`        | `develop` tại `c9a8d8e`, sạch khi khảo sát, kém ref `origin/develop` cục bộ 3 commit.                                                                                       |
| Mobile `smartchain_mobile` | `feat/noti` tại `14c44af`, sạch khi khảo sát. Cần ghi phiên bản thật của app khi nghiệm thu.                                                                                |

## Hiện trạng và bằng chứng

- Đã mở ORCA production trên Chrome với vai trò Chủ cửa hàng. Đã vào danh mục và phiếu gửi hàng. Phiên này thiếu quyền Manager/Staff. Chưa xác minh được màn hình in trong tài khoản kho, máy in, tem đã dán, thông báo và lần quét thật. Hồ sơ phát hành 26/11 của [ORCA-MOB-PUTAWAY-001](./ORCA-MOB-PUTAWAY-001.md) ghi các PR phát hành liên quan đến cất hàng và QR kệ.
- Web Manager đã có `WarehouseLayoutPanel.tsx` → `BinLabels.tsx`, in từ `bin.barcode` đã lưu. Web `PickLineLabels.tsx` in QR kệ/SKU/lô theo dòng soạn. `PutawayWorkspace.tsx` đã có SKU/lô trên task và lịch sử chứa ô kệ, số lượng thực cất, kể cả khi chia nhiều ô. Hiện thiếu điểm in SKU/lô trên task cất hàng của Manager.
- `picking.service.ts` trả mã đơn, SKU, lô, ô kệ và số lượng. Luồng xác nhận hiện so sánh SKU thô và mã kệ nội bộ. Web và mobile đã có tra mã QR kệ trong kho. Mã sản phẩm cấu hình trong danh mục chưa được dùng để xác nhận soạn. Web có hướng dẫn từng bước, mobile mở các ô quét đồng thời. Quy tắc từ 18/11 hiện cho bỏ qua lô với SKU không theo dõi hạn dùng khi ô chỉ có một lô. Yêu cầu mới về quét lô thay đổi quy tắc này.
- `pick-wave-request.service.ts` phát `pick.wave_ready` sau khi tạo đợt. `OpsEventMapper` hiện bỏ định danh người nhận nên sự kiện phát rộng cho Staff trong kho. Máy khách mobile mở màn hình soạn chung. Cần kiểm tra thông báo từ ghi sự kiện đến lúc Staff bấm mở đúng đợt.

## Hợp đồng và phạm vi đề xuất

### Tem và thao tác của Manager

1. Manager in QR ô kệ từ sơ đồ kho. Giữ payload `bin.barcode` hiện hành, dùng lại tem đã dán ở các lần nhập sau. In lại khi mất hoặc hỏng. Hướng dẫn đặt tem ở mặt kệ dễ quét và xác minh trên thiết bị Staff.
2. Thêm **In tem SKU/lô** trên task cất hàng khi đã có lô thực tế sau kiểm nhận. Cho in trước khi Staff xác nhận cất, và in lại từ task hoàn thành. Bản xem in ghi SKU, tên hàng và mã lô bằng chữ đọc được. Mã kệ và số lượng thực cất hiển thị theo từng dòng lịch sử. Tem SKU/lô dùng cho đúng hàng/thùng cùng lô và vẫn dùng được nếu hàng chuyển ô.
3. Dùng hai QR phân biệt theo bước, `ORCA:SKU:<productId>` và `ORCA:LOT:<lotId>`. Payload lấy từ dữ liệu task có quyền đọc. Các mã SKU/lô đã in theo định dạng hiện có tiếp tục được nhận qua ánh xạ đúng dòng được giao. Cả xác nhận cất có đủ các lượt quét và xác nhận soạn đều nhận được tem mới. Luồng cất chuẩn hóa về SKU/mã lô của task đã khóa trước khi ghi để trigger hiện tại vẫn kiểm đúng dữ liệu. Khi hàng có mã quét cấu hình và nhận diện được duy nhất tại ô đang soạn, Manager giữ mã hàng đó và bổ sung tem lô nếu thiếu mã lô. Khi mã hàng trùng với mặt hàng khác trong ô, dùng tem SKU ORCA. Không đưa dữ liệu người mua, đơn hàng hoặc số lượng vào payload.
4. Giữ bước dán và xác minh tem trong hướng dẫn thao tác trước khi Staff xác nhận cất. Đề xuất dùng bước vận hành và bản in lại, không tự ghi nhận đã in/dán từ lệnh in của trình duyệt và không thêm trạng thái chặn đưa tồn vào phân bổ. Nếu cần bắt buộc xác nhận dán trên hệ thống, chốt riêng trước khi thiết kế trạng thái tồn hoặc điều kiện giao đợt.

### Nhận đợt và xác nhận lấy hàng

1. Ghi `pick.wave_ready` từ đợt đã tạo thành công cùng transaction qua outbox platform hiện có. Dữ liệu gồm `waveId`, `waveCode` thực, `warehouseId`, `recipientUserId` của Staff đang được giao và `orderCount` theo số đơn cha phân biệt. Khóa dedup theo đợt và người nhận. Mapper kiểm đúng người nhận và assignment kho hiện hành. Relay xử lý retry/reconnect và mở đúng đợt trong web/mobile. Chỉ dùng một đường phát sự kiện.
2. Giữ endpoint xem đợt `GET /v1/warehouse-ops/waves/:id` và xác nhận `POST /v1/warehouse-ops/pick-lines/:id/confirm`. Mở rộng bản đọc theo lựa chọn `scanContract=2` cho trường cần đối chiếu (`binBarcode`, `productBarcode`, định danh SKU/lô và khả năng nhận mã gốc). Giữ bản trả lời mặc định tương thích với web cũ có schema nghiêm ngặt. Bản in tem putaway đọc projection giới hạn trong task/warehouse đã được phân quyền, qua lựa chọn phiên bản trên danh sách/chi tiết hoặc tài nguyên nhãn riêng nếu danh sách hiện thiếu trường. Hợp đồng đã xác nhận tại server mới quyết định quyền và giá trị được chấp nhận.
3. Web và mobile hiển thị mã đơn/phần kiện, SKU/tên hàng, mã lô, ô kệ, số cần lấy và số còn lại. Chỉ mở bước tiếp theo khi mã hiện tại khớp **kệ → sản phẩm → lô → số lượng/xác nhận**. Với tem gộp cũ, mỗi lần quét chỉ xác thực bước đang mở. Quét sai báo lỗi theo đúng loại mã và giữ nguyên bước, đổi dòng/đợt xóa dữ liệu quét. Thiết bị quét gõ như bàn phím, camera và mẫu mã đã in đều cần kiểm thử.
4. Server kiểm tra assignment/version/quyền, mã kệ bền vững hoặc mã kệ hợp lệ cũ, mã SKU/bao bì đã nhận diện, lô được phân bổ và số lượng còn lại trước khi ghi pick hoặc tiêu thụ giữ tồn. Không thay quyền Manager duyệt lô thay thế hay sổ tồn hiện có. Bỏ ngoại lệ thiếu `lotScan` sau khi web/mobile hỗ trợ và kho đã có tem cho cả lô nội bộ, kể cả hàng đang nằm trên kệ. Giữ `clientScanId` và tính idempotent hiện hành. Chuyển đổi mã theo dữ liệu kho đã ủy quyền.

## Phân công và giới hạn file

| Owner                     | File hoặc phạm vi được sửa sau duyệt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend soạn và thông báo | `packages/allocation/src/lib/{domain/pick-scan.ts,dto/picking.dto.ts,services/picking.service.ts,services/pick-wave-request.service.ts}`, `apps/api/src/app/orders/picking.controller.ts`, mapper/relay và test liên quan dưới `packages/fanout/`.                                                                                                                                                                                                                                                                                    |
| Backend dữ liệu tem       | `packages/inventory/src/lib/services/putaway-confirmation.service.ts`, `packages/inventory/src/lib/dto/putaway-confirmation.dto.ts`, controller putaway hiện hành và spec tương ứng. Dùng lại quyền đọc task và lookup kệ.                                                                                                                                                                                                                                                                                                            |
| Web Manager/Staff         | `src/features/inbound/{api/putawayApi.ts,components/PutawayWorkspace.tsx,components/PutawayWorkCards.tsx}`, `src/features/catalog/components/{BinLabels,WarehouseLayoutPanel}.tsx` nếu cần chia sẻ mẫu in, `src/features/orders/{api/pickingApi.ts,components/PickingWorkspace.tsx,components/PickLineLabels.tsx}`, helper/parser barcode hiện có, thông báo liên quan, i18n vi/en và test tương ứng. Hướng dẫn Manager đặt ở `docs/SPRINT5-ALLOCATION-PICKING.md` của backend hoặc tài liệu nhập kho web hiện hành ở repo phụ trách. |
| Mobile Staff              | `lib/features/picking/`, `lib/app/orca_app_shell.dart`, presenter thông báo hiện có và test picking/thông báo.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Codex Master              | Hợp đồng và rollout. Nếu cần thêm quyền ghi platform outbox, Master sở hữu migration/RLS `packages/db/prisma/` và phối hợp với [ORCA-ASN-POLICY-001](./ORCA-ASN-POLICY-001.md). Reviewer độc lập kiểm diff thực và phạm vi quyền kho.                                                                                                                                                                                                                                                                                                 |

## Nghiệm thu và cách kiểm thử

| Mốc          | Bằng chứng cần ghi                                                                                                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. In và dán | Manager mở task đủ điều kiện, in SKU/lô mới và QR kệ từ sơ đồ. So payload kệ trước/sau lần nhập tiếp theo. In lại task đã cất nhiều ô. Đối chiếu bản in vật lý với sản phẩm/thùng, lô và ô kệ. Xác nhận cất với đủ lượt quét nhận tem mới và tem cũ, từ chối tem sai SKU/lô. Việc in lại không phát sinh movement hoặc đổi tồn. |
| 2. Giao đợt  | Đơn phân bổ thành công, đợt giao cho Staff A, Staff A nhận và mở đúng đợt trên web/mobile. Staff B cùng kho, tài khoản khác kho và Staff đã bị thu hồi assignment không nhận/đọc thông báo đợt. Kiểm retry relay và reconnect sau mất mạng.                                                                                     |
| 3. Soạn hàng | Trên thiết bị Staff, kiểm thông tin đơn và số lượng, thử sai kệ, sai SKU, sai lô, quét sai thứ tự, thiếu lô và vượt số lượng. Mọi lần lỗi giữ nguyên tồn/giữ tồn. Tem in, mã hàng cấu hình hợp lệ và QR kệ cũ qua được. Kiểm trùng mã, lô nội bộ, quét lại yêu cầu và xác nhận một phần. Lần xác nhận đúng chỉ trừ tồn một lần. |
| 4. Tích hợp  | Test có DB thật kiểm assignment/outbox/stock/warehouse isolation. Chạy gate từng repo, ghi SHA/bản app. Reviewer độc lập xem diff, lệnh và kết quả. Test máy in/camera ở kho thử hoặc khu vực được cho phép, ghi bằng chứng đã in, dán và quét.                                                                                 |

- Backend dự kiến `npm exec nx -- run allocation:test --runInBand`, `node scripts/run-allocation-tests.mjs`, `npm exec nx -- run fanout:test --runInBand`, `npm run check:local`. Nếu sửa RLS, chạy bộ DB dùng một lần và `npm exec nx -- run db:rls`.
- Web dự kiến `node --test tests/putaway-api.test.mjs tests/putaway-work-ui.test.mjs tests/picking*.test.mjs`, `node tests/putaway-workflow-browser.mjs`, `npx tsc --noEmit`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build`.
- Mobile dự kiến `flutter analyze` và `flutter test --no-pub test/picking_flow_test.dart test/realtime_notifications/realtime_notifications_test.dart test/orca_app_shell_test.dart`. Dùng kho thử với tài khoản đúng vai, thiết bị và máy in để đối chiếu cả QR kệ lâu dài và tem hàng/lô.

### Kết quả trước thay đổi, 28/11/2026

- Backend `NX_DAEMON=false npm exec nx -- run allocation:test --runInBand --testPathPatterns=pick-scan --skipNxCache` đạt 10 test, mã thoát 0.
- Web `node --test tests/putaway-api.test.mjs tests/putaway-work-ui.test.mjs tests/picking-barcode.test.mjs tests/picking-navigation.test.mjs tests/asn-api.test.mjs tests/product-catalog.test.mjs tests/receiving-api.test.mjs tests/ss-1302-receipt-field-contracts.test.mjs` đạt 189 test, mã thoát 0. Đây là lượt chạy chung của hai task.
- Mobile `flutter test --no-pub test/picking_flow_test.dart test/realtime_notifications/realtime_notifications_test.dart test/inspection_count_test.dart` dừng trước khi chạy test do cache SDK Homebrew ngoài vùng ghi được. Lượt thử qua Flutter snapshot đã cài cũng dừng vì không mở được `bin/cache/lockfile`. Kiểm tra trên app và kiểm tra vật lý vẫn chưa xác minh.

### Kiểm tra Mobile trên checkout hiện tại, 28/11/2026

Kiểm tra checkout Mobile `feat/noti` đang có diff ngày 28/11/2026. Chạy `flutter test --no-pub --reporter expanded test/picking_flow_test.dart test/orca_app_shell_test.dart test/realtime_notifications/realtime_notifications_test.dart test/inspection_count_test.dart test/dio_mobile_inbound_api_client_test.dart test/inbound_navigation_test.dart` sau khi cấp quyền ghi cache SDK Homebrew. Có 79 test qua và 2 test lỗi, exit 1. Cả hai lỗi ở `test/picking_flow_test.dart`. Test retry HTTP 503 chưa quét lô nên controller dừng trước API. Test HTTP 422 dùng SKU sai từ đầu nên controller báo lỗi tại bước quét. Hai test cần chạy lại với fixture đi được đến API. Chưa xác minh luồng mới trên thiết bị, máy in và camera của kho thử.

### Kiểm thử lại Mobile sau sửa, 28/11/2026

- App Staff: `flutter --suppress-analytics test --no-pub --reporter expanded test/picking_flow_test.dart test/orca_app_shell_test.dart test/realtime_notifications/realtime_notifications_test.dart test/inspection_count_test.dart test/dio_mobile_inbound_api_client_test.dart test/inbound_navigation_test.dart` đạt 84/84. Hai fixture retry dùng đủ mã tới API. Ca hồi quy mới xác nhận SKU trước kệ, sai SKU, sai lô và thiếu lô đều không gửi lệnh. Chạy lại đích danh nhóm retry sau khi bỏ thay đổi định dạng ngoài phạm vi đạt 2/2.
- API: `jest --config apps/api/jest.config.cts --runInBand --runTestsByPath apps/api/src/app/inventory/mobile-inbound.controller.spec.ts apps/api/src/app/inventory/mobile-inbound.service-adapter.spec.ts -t 'lookup|session|count|putaway|Staff destination'` đạt 17/17, gồm chặn ở bước kiểm tem trước khi đổi ô kệ. Jest tại `packages/allocation/jest.config.cts` chạy đúng `allocation-services.spec.ts` với mẫu `previews wave|previews eligible|full page of unapproved|wrong SKU|wrong bin|LOT_SCAN_REQUIRED` đạt 5/5.
- PostgreSQL 16 tạm: Jest với `packages/inventory/jest.integration.config.cts`, `--runInBand --runTestsByPath packages/inventory/src/lib/services/putaway-confirmation.service.integration.spec.ts -t 'requires scoped Manager label verification for the actual bin'` đạt 1/1. Vai trò `app_user` theo bootstrap. Lượt đầu dùng role thử `orca_app` chưa có grant bảng, dừng trước fixture. Ca cuối xác nhận tem của ô khác không mở chặn, lần xác nhận sai không ghi tồn, và Staff xác nhận cất được sau khi Manager duyệt tem đúng ô.
- Review độc lập không có lỗi chặn trong phần đã sửa. Kiểm camera, tem in, thông báo trên thiết bị và kho thử còn mở. CI local không chạy.

### Sửa các test lỗi trước commit, 28/11/2026

Đã được yêu cầu sửa theo log. Cập nhật contract test của Fanout theo sự kiện giao đợt có người nhận và kiểm Staff cùng kho không được giao. Kiểm mặc định bắt buộc quét lô và ngoại lệ rollback bằng môi trường cô lập trong spec Allocation. Bổ sung hai route tem kho vào bảng audit quyền. Chạy Jest trực tiếp theo tệp và nhóm test. Phạm vi chỉ sửa test cho hợp đồng đã duyệt, không cần đổi API hoặc migration.

- `jest --config packages/fanout/jest.config.cts --runInBand --runTestsByPath packages/fanout/test/realtime-notifications/realtime-e2e.spec.ts -t 'relays Flows 1-3'` đạt 1/1. Kiểm thông báo đúng người nhận và đúng đợt. Staff khác cùng kho không nhận.
- `jest --config packages/allocation/jest.config.cts --runInBand --runTestsByPath packages/allocation/src/lib/services/allocation-services.spec.ts -t 'PickingService.confirm without a lot scan'` đạt 4/4. Mặc định chặn thiếu mã lô. Cờ rollback chỉ chấp nhận một lô không theo dõi hạn.
- Bảng audit route kiểm hai route tem kho chỉ dành cho Manager. Xem lệnh và tổng số ca ở [master plan D11](./ORCA-SELLER-FREIGHT-001.md).

### Hồi quy ca chia tác vụ cất hàng, 28/11/2026

Ca split trong `packages/inventory/src/lib/services/putaway-confirmation.service.integration.spec.ts` phải xác minh tem với Manager cho đúng từng tác vụ và ô đích trước khi Staff xác nhận. Giữ các kiểm tra số lượng, tồn kho, trạng thái phiếu và quyền trên API hiện có. Chạy đích danh ca split và ca từ chối xác nhận khi thiếu tem đúng ô trên PostgreSQL tạm với role ứng dụng hạn chế. Không chạy CI local.

Kết quả PostgreSQL 16 tạm với `orca_app`: 2/2 ca tem qua, gồm chia đủ 7 đơn vị và chặn xác nhận khi chưa có đúng tem cho ô đích. Prettier trên tệp spec và `git diff --check` qua. Xem lệnh Jest tại [ORCA-ASN-POLICY-001](./ORCA-ASN-POLICY-001.md).

### Hồi quy timeout khi kiểm tra từ chối đổi về cùng ô, 28/11/2026

Log CI xác nhận transaction ghi bằng chứng phiếu nhập trong fixture hết hạn sau 10.199 giây, trước khi gọi thao tác đổi ô. Chạy riêng ca `SS-1304 sameDestination` với PostgreSQL tạm để đối chiếu. Cấp ngân sách 15 giây cho client Prisma dùng tạo bằng chứng trong fixture của spec cất hàng. Giữ ngân sách của client kiểm tra nghiệp vụ, giới hạn chờ khóa, quyền, API và schema hiện có. Ca này phải nhận `INBOUND.PUTAWAY_CONFLICT` khi chọn lại ô hiện tại và giữ các kiểm tra không ghi phiếu đổi ô hoặc cập nhật tồn. Mô phỏng độ trễ 10,2 giây trên database tạm để so sánh trước và sau sửa. Chỉ chạy đúng ca này, không chạy CI local.

PostgreSQL 16 với role `orca_app`: lượt gốc không mô phỏng độ trễ đạt 1/1. Sau khi chèn độ trễ tạm 10,2 giây vào câu khóa phiếu trong bước presign, code cũ tái hiện Prisma `P2028` ở 10.208 giây. Với bản sửa và cùng độ trễ, ca đạt 1/1, 58 ca ngoài bộ lọc. Prettier trên spec và `git diff --check` qua. Nguyên nhân gây chậm riêng trên runner CI chưa xác minh.

```sh
node_modules/.bin/jest --config packages/inventory/jest.integration.config.cts \
  --runInBand --runTestsByPath \
  packages/inventory/src/lib/services/putaway-confirmation.service.integration.spec.ts \
  -t 'SS-1304 rejects sameDestination and rolls back proof/holds/stock$'
```

### Hồi quy timeout khi duyệt phiếu và ghi tồn, 28/11/2026

Log kế tiếp xác nhận UC-41 hết ngân sách Prisma ở 12,545 giây. UC-44 dừng ở bước ghi tồn của fixture với lỗi contention đã được chuyển sang thông báo chung. Cả hai ca qua khi chạy riêng trên PostgreSQL 15 với role hạn chế. Kiểm tra trước và sau sửa bằng cùng một độ trễ mô phỏng ở truy vấn khóa dòng nhận hàng. Mô phỏng kiểm tra được cơ chế hết hạn và cách hiển thị lỗi, còn nguyên nhân gây chậm trên runner và mã DB gốc của UC-44 trong lượt CI vẫn cần bằng chứng từ runner.

Phạm vi kiểm thử đã yêu cầu sửa gồm hai spec `receipt-review.service.integration.spec.ts` và `putaway-confirmation.service.integration.spec.ts`. Cấp ngân sách 20 giây cho client ứng dụng của hai spec, dùng cùng client cho các bước tạo bằng chứng, duyệt phiếu và ghi tồn trong spec cất hàng để tránh mỗi fixture có ngân sách riêng. Các quyền RLS, thời gian chờ khóa, logic nghiệp vụ, ngân sách runtime và các test đo hiệu năng tiếp tục theo hợp đồng hiện tại. Chỉ chạy các ca UC-41, UC-44, `sameDestination` và hồi quy cạnh tranh liên quan. Không chạy CI local.

Trên PostgreSQL 15 tạm với `orca_app` và `orca_worker_app`, baseline 2/2 ca qua khi không chèn độ trễ. Với truy vấn chậm 10,3 và 12,55 giây, baseline tái hiện cả hai lỗi. Cùng độ trễ sau sửa đạt 2/2. Sau khi bỏ độ trễ, các ca `sameDestination`, cạnh tranh di chuyển cùng phiên bản tồn và cạnh tranh duyệt cùng phiếu đạt 3/3. Prettier trên hai spec và `git diff --check` đạt. Review độc lập không có lỗi chặn. Các suite kiểm đếm đồng thời, giới hạn bằng chứng và cạnh tranh sức chứa ngoài hai spec vẫn có thể gặp lỗi tương tự dưới ngân sách 10 giây. Chưa xác minh lại trên runner GitHub Actions.

```sh
spec_dir=packages/inventory/src/lib/services
node_modules/.bin/jest --config packages/inventory/jest.integration.config.cts \
  --runInBand --runTestsByPath "$spec_dir/putaway-confirmation.service.integration.spec.ts" \
  "$spec_dir/receipt-review.service.integration.spec.ts" \
  -t 'reserves incoming putaway capacity even while the destination has no physical stock|uses a restricted directory and rejects tickets after cutoff or Owner revocation'
node_modules/.bin/jest --config packages/inventory/jest.integration.config.cts \
  --runInBand --runTestsByPath "$spec_dir/putaway-confirmation.service.integration.spec.ts" \
  "$spec_dir/receipt-review.service.integration.spec.ts" \
  -t 'SS-1304 rejects sameDestination and rolls back proof/holds/stock$|UC-44 two concurrent intents cannot spend the same stock revision$|serializes duplicate and competing decisions with one approval effect$'
```

## Thứ tự và bước tiếp theo

1. Sau duyệt, khóa parser/DTO, sự kiện và mốc chuyển sang yêu cầu quét lô. Xác minh kho thử có Manager, Staff và hàng/lô mẫu. Ghi vai trò, bản web/app và bằng chứng trước khi thay đổi.
2. Triển khai in/tra mã mới và sự kiện nhận đợt. Hồi quy nhãn đã dán, sự kiện giao đợt và quyền đọc. Phủ tem cho lô nội bộ tồn cũ, triển khai client tương thích rồi mới bật yêu cầu quét lô phía server. Nếu cần rollback bước bắt buộc lô, khôi phục chính sách trước trong khi vẫn giữ parser đọc được tem đã phát.
3. Chạy nghiệm thu từ đặt hàng đến xác nhận lấy hàng trên kho thử. Bổ sung bằng chứng vật lý và kết quả review. Phát hành production là quyết định riêng của người dùng.

## Quyết định đã chốt, 28/11/2026

- Người dùng duyệt hai kế hoạch. Manager xác minh đã dán tem trước khi Staff xác nhận cất, theo từng ô dự định cất, kể cả ô thay thế.
- Kiểm thử kho thử trước. Không chạy bộ CI local.
