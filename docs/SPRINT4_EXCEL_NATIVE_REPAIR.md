# Excel sửa file và làm mất sheet Don hang

Ngày kiểm chứng: 14/10/2026.

## Nguyên nhân và sửa lỗi

File tải từ ORCA còn nguyên tiêu đề và dữ liệu trong ZIP, nhưng Microsoft Excel không mở được bằng `Workbooks.Open` ở chế độ bình thường. Khi người dùng chọn sửa file, sheet Don hang bị mất nội dung.

ExcelJS đang xuất các phần tử trong sheetPr theo thứ tự tabColor → pageSetUpPr → outlinePr khi đặt outlineProperties và cấu hình in cùng lúc. Schema CT_SheetPr yêu cầu tabColor → outlinePr → pageSetUpPr ([schema của Microsoft Open XML SDK](https://github.com/dotnet/Open-XML-SDK/blob/main/data/schemas/schemas_openxmlformats_org_spreadsheetml_2006_main.json)).

Bỏ outlineProperties khai báo tường minh, giữ nguyên outlineLevel/hidden trên các cột và cấu hình in. Excel dùng thiết lập mặc định cho vị trí phần tổng hợp. Không sửa dependency hay thay đổi cấu trúc dữ liệu nhập.

## Bằng chứng

- File tải ban đầu bị Excel từ chối mở bình thường (0x800A03EC).
- Bản sao chỉ loại bỏ outlinePr mở được, đủ 4 sheet và 101 dòng của Don hang. Đây là phép đối chiếu giữ nguyên các phần khác của file.
- File xuất bằng hàm production sau sửa mở được bằng Microsoft Excel, không dùng chế độ repair/recover.
- Excel đọc đủ tiêu đề cả 4 sheet, 12 cột hiện sẵn và các quy tắc kiểm tra điện thoại, tỉnh/phường, SKU, số lượng, tiền.
- Kiểm tra trực tiếp Outline.ShowLevels: mức 2 mở M/O/P, mức 1 thu gọn; N/Q vẫn ẩn trong cả hai trạng thái. File được mở chỉ đọc trong một phiên Excel ẩn riêng, không sửa file/phiên người dùng.
- Bổ sung kiểm thử kiểm tra thứ tự XML thực tế trong ZIP XLSX để bắt lỗi mà ExcelJS load/save không phát hiện.

Ảnh render và kiểm thử đọc lại bằng ExcelJS trước đây không chứng minh được tính tương thích với Microsoft Excel. Không dùng chúng thay cho kiểm tra native đối với lỗi này.

Log kiểm tra Excel: `outputs/excel-repair-20261014/native-excel.json` ở thư mục workspace cha. Mẫu mới: `outputs/excel-repair-20261014/orca-orders.xlsx`. Các file chẩn đoán là bằng chứng nội bộ, không phải mẫu bàn giao.
