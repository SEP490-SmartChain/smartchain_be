import type { Workbook, Worksheet, DataValidation } from 'exceljs';

const TEAL = 'FF0F766E';
const NAVY = 'FF263B59';
const INK = 'FF172B4D';
const LINE = 'FFE2E8F0';
const MAX_VND = 999999999999;

function wholeNumber(min: number, max: number, prompt: string): DataValidation {
  return {
    type: 'whole',
    operator: 'between',
    allowBlank: true,
    formulae: [min, max],
    showErrorMessage: true,
    errorStyle: 'stop',
    errorTitle: 'Kiểm tra số đã nhập',
    error: `Nhập số nguyên từ ${min.toLocaleString('vi-VN')} đến ${max.toLocaleString('vi-VN')}. Không nhập ký hiệu tiền hoặc công thức.`,
    showInputMessage: true,
    promptTitle: 'Cách điền',
    prompt,
  };
}

export function writeOrderGuide(
  sheet: Worksheet,
  products: readonly { sku: string; name: string }[] = [],
  hasShipPolicy = false,
): void {
  sheet.columns = [
    { width: 24 },
    { width: 35 },
    { width: 12 },
    { width: 20 },
    { width: 36 },
    { width: 38 },
  ];
  const first = products[0]?.sku ?? 'SP-A (ví dụ)';
  const second = products[1]?.sku ?? 'SP-B (ví dụ)';
  const example = [
    ['MỘT ĐƠN NHIỀU SẢN PHẨM: LẶP CÙNG MÃ ĐƠN'],
    [
      'Mỗi dòng là MỘT SẢN PHẨM. Những dòng có cùng Mã đơn được ORCA gộp thành MỘT ĐƠN.',
    ],
    [
      'Mã đơn của shop',
      'Sản phẩm',
      'Số lượng',
      'Giá bán / cái',
      'Các khoản tiền (cột riêng)',
      'Người nhận và địa chỉ',
    ],
    [
      'SHOP-001',
      first,
      2,
      200000,
      hasShipPolicy
        ? 'Giảm 50.000; đã trả 100.000; Khách trả mức shop đã báo: 30.000'
        : 'Giảm 50.000; đã trả 100.000; phí ship 30.000',
      'Điền đầy đủ ở dòng này',
    ],
    [
      'SHOP-001',
      second,
      1,
      100000,
      'ĐỂ TRỐNG — đã điền ở dòng đầu',
      'ĐỂ TRỐNG — cùng người nhận dòng trên',
    ],
    [
      'SHOP-002',
      first,
      1,
      200000,
      'Điền khoản tiền của đơn SHOP-002',
      'Điền người nhận của đơn SHOP-002',
    ],
    [
      'KẾT QUẢ: bảng trên tạo 2 đơn. SHOP-001 có 2 sản phẩm, SHOP-002 có 1 sản phẩm. Giá trong ví dụ là minh họa.',
    ],
    [
      'ĐƠN CÓ 3, 4… SẢN PHẨM: thêm từng dòng cùng Mã đơn, chọn SKU khác và nhập số lượng/giá. Giảm giá, tiền đã trả và phí ship nhập vào các cột riêng, chỉ ở dòng đầu.',
    ],
    [
      'Chỉ điền sheet Don hang để upload. Bảng minh họa này không được nhập thành đơn. Không đổi mã giữa các dòng của cùng một đơn.',
    ],
  ];
  example.forEach((values, index) => {
    const row = sheet.addRow(values);
    const banner = [0, 1, 6, 7, 8].includes(index);
    if (banner) sheet.mergeCells(row.number, 1, row.number, 6);
    row.height = index === 0 ? 40 : index === 2 ? 36 : 52;
    row.eachCell((cell) => {
      cell.font = {
        name: 'Arial',
        size: index === 0 ? 14 : 11,
        bold: index === 0 || index === 2,
        color: { argb: index === 0 || index === 2 ? 'FFFFFFFF' : INK },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: {
          argb:
            index === 0 || index === 2
              ? TEAL
              : index === 3 || index === 4
                ? 'FFE0F2FE'
                : index === 5
                  ? 'FFF3E8FF'
                  : 'FFF1F5F9',
        },
      };
      cell.alignment = { vertical: 'middle', wrapText: true };
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFFFFFFF' } } };
    });
    if (index >= 3 && index <= 5) row.getCell(4).numFmt = '#,##0';
  });
  const rows = [
    [
      'ORCA • NHẬP ĐƠN EXCEL',
      'Mỗi dòng là một sản phẩm • Tối đa 100 dòng • Số tiền tính bằng VND',
    ],
    [
      'BẮT ĐẦU',
      '1. Điền giá mặc định theo SKU ở San pham nếu muốn tái sử dụng. 2. Điền Don hang. 3. Tải file lên ORCA → Kiểm tra dữ liệu → Xác nhận.',
    ],
    [
      'ĐỌC MẪU',
      '* = bắt buộc ở dòng đầu mỗi đơn. Sản phẩm và số lượng bắt buộc ở mọi dòng. Ô vàng là nơi nhập giá mặc định. Màu tiêu đề phân nhóm người nhận / sản phẩm / thanh toán.',
    ],
    [
      '01 • NGƯỜI NHẬN',
      'Tên, điện thoại 10 số bắt đầu bằng 0, số nhà/tên đường. Chọn tỉnh trước rồi chọn phường/xã. Không cần UUID hay mã địa chỉ.',
    ],
    [
      '02 • SẢN PHẨM VÀ GIÁ',
      'Chọn sản phẩm hoặc gõ mã SKU chính xác. Nhập số lượng nguyên dương. Giá bán tại dòng đơn được ưu tiên; để trống sẽ lấy giá trong San pham. Chưa có giá ở cả hai nơi thì ORCA yêu cầu bổ sung, không tự coi là 0.',
    ],
    [
      'Bảng giá theo SKU',
      'San pham là bảng giá do shop nhập và lưu trong file này, không cập nhật danh mục trên ORCA. Nhập giá một lần cho mỗi SKU, giữ file để dùng tiếp. Giá 0 là hàng miễn phí và phải được khai báo rõ. Không dùng giá trị khai báo làm giá bán.',
    ],
    [
      '03 • THANH TOÁN TOÀN ĐƠN',
      hasShipPolicy
        ? 'Điền giảm giá, tiền hàng đã trả và chọn chính sách phí ship ở dòng đầu của đơn. Giảm giá và tiền hàng đã trả có thể để trống (0 VND).'
        : 'Giảm giá, tiền hàng đã trả, phí giao hàng và phí đã trả chỉ điền ở dòng đầu của đơn; để trống = 0. Các dòng sản phẩm tiếp theo để trống các khoản này.',
    ],
    [
      'Giảm giá và đặt cọc',
      'Giảm giá làm giảm tiền hàng. Đặt cọc là tiền hàng khách đã trả, không làm thay đổi đơn giá. Tiền đã trả là shop khai báo, chưa phải xác minh ngân hàng.',
    ],
    [
      'Phí giao hàng với khách',
      hasShipPolicy
        ? 'Shop bao ship: để trống mức phí. Khách trả mức shop đã báo: nhập một mức phí cho cả đơn. Khách trả theo báo giá DVVC: để trống mức phí, ORCA chốt cước từng kiện sau đóng gói.'
        : 'Phí giao hàng thu khách là toàn bộ phí đã thỏa thuận; để trống hoặc 0 nếu shop miễn phí. Nếu khách đã trả trước phí ship, mở nhóm nâng cao để điền phần đã trả; ORCA chỉ thu phần còn lại. Đây không phải cước ORCA tính cho shop.',
    ],
    [
      'Số tiền thu khi giao',
      hasShipPolicy
        ? 'Ba cột xanh bên phải tính số tiền ở dòng đầu mỗi đơn. Với báo giá DVVC, số tiền còn thu khi giao hiển thị tiền hàng còn thu và phí ship chờ tính. Sửa dữ liệu ở các ô nhập liệu.'
        : 'Ba cột xanh bên phải tự tính: Tổng khách phải thanh toán = tiền hàng − giảm giá + phí ship; Khách đã trả = tiền hàng đã trả + phí ship đã trả; Còn thu = tổng thanh toán − đã trả. Chỉ hiện ở dòng đầu mỗi đơn. Sửa ở cột nhập liệu, không sửa kết quả.',
    ],
    [
      'ĐƠN NHIỀU SẢN PHẨM',
      'Mã đơn của shop: tự đặt (ví dụ SHOP-001) hoặc lấy từ kênh bán hàng; không cần tạo đơn trên ORCA trước. Lặp cùng mã ở mọi dòng của đơn. Chỉ dòng đầu điền người nhận, địa chỉ, thanh toán. Đơn khác dùng mã khác; mỗi SKU một dòng.',
    ],
    [
      'Ví dụ • Dòng đầu',
      'SHOP-001 | Người nhận và địa chỉ đầy đủ | SKU-A | 2 | giá riêng hoặc để trống dùng bảng giá | các khoản giảm/đã trả/phí của cả đơn.',
    ],
    [
      'Ví dụ • Dòng tiếp theo',
      'SHOP-001 | Để trống người nhận/địa chỉ/thanh toán | SKU-B | 1 | giá riêng hoặc để trống dùng bảng giá.',
    ],
    [
      'ĐƠN MỘT SẢN PHẨM',
      'Có thể để trống mã đơn; ORCA tạo mã từ tham chiếu ẩn đã có sẵn. Nhập trên 100 dòng có sẵn, không xóa cột ẩn hoặc tạo lại sheet thủ công.',
    ],
    [
      'THÔNG TIN NÂNG CAO',
      hasShipPolicy
        ? 'Mẫu có 13 cột nhập liệu A–M và 3 cột kết quả xanh Q–S. Bấm số 2 ở góc trên trái để mở Giá trị khai báo (N) và Kênh bán hàng (O).'
        : 'Mẫu có 12 cột nhập liệu A–L và 3 cột kết quả xanh R–T. Bấm số 2 ở góc trên trái bảng Excel để mở Phí giao hàng khách đã trả (M), Giá trị khai báo (O), Kênh bán hàng (P); bấm số 1 để thu gọn. Ô giá trống dùng bảng giá theo SKU; thiếu giá sẽ báo cần kiểm tra.',
    ],
    [
      'GIÁ TRỊ MẶC ĐỊNH',
      hasShipPolicy
        ? 'Giá trị khai báo trống lấy tổng tiền hàng trước giảm giá. Kênh bán hàng trống lấy Excel. Giữ các cột ẩn và công thức có sẵn. Khi tải file lên, ORCA tính lại từ dữ liệu gốc.'
        : 'Phí giao hàng đã trả: để trống = 0. Giá trị khai báo: để trống = tổng tiền hàng trước giảm giá. Kênh bán hàng: để trống = Excel. Chính sách phí ship tự suy ra từ phí đã nhập. Giữ các cột ẩn và công thức có sẵn. ORCA tính lại từ dữ liệu gốc khi upload, không lấy số tiền ở cột kết quả.',
    ],
    [
      'KIỂM TRA VÀ NHẬP LẠI',
      'Xem các dòng lỗi và mức tiền cần sửa trên ORCA. Giữ nguyên mã đơn/tham chiếu khi thử lại; đơn đã tồn tại không được tạo thêm. Sửa đơn đã được tiếp nhận bằng cách nhập lại nội dung khác sẽ bị báo xung đột.',
    ],
    [
      'DANH MỤC',
      'Sản phẩm/địa chỉ là dữ liệu tại lúc tải mẫu; tối đa 5.000 sản phẩm đang hoạt động. Khi có SKU hoặc địa chỉ mới, tải mẫu mới; giữ giá theo SKU của shop nếu cần.',
    ],
  ];
  rows.slice(1).forEach((values) => {
    const row = sheet.addRow(values);
    sheet.mergeCells(row.number, 2, row.number, 6);
    row.height = 64;
    row.alignment = { vertical: 'middle', wrapText: true };
    row.font = { name: 'Arial', size: 11, color: { argb: INK } };
    row.getCell(1).font = {
      name: 'Arial',
      size: 11,
      bold: true,
      color: { argb: TEAL },
    };
    row.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: {
        argb: row.number % 2 ? 'FFF1F5F9' : 'FFFFFFFF',
      },
    };
  });
  // The caller for the Google Sheets variant replaces guide rows with its own workflow.
  sheet.views = [{ showGridLines: false }];
  sheet.properties.tabColor = { argb: TEAL };
  sheet.pageSetup = {
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
  };
}

export function styleOrderTemplate(
  book: Workbook,
  hasShipPolicy = false,
): void {
  const sheet = book.getWorksheet('Don hang');
  const products = book.getWorksheet('San pham');
  const addresses = book.getWorksheet('Dia chi');
  if (!sheet || !products || !addresses) return;
  sheet.views = [
    {
      state: 'frozen',
      ySplit: 1,
      xSplit: 1,
      showGridLines: false,
      zoomScale: 85,
    },
  ];
  sheet.properties.tabColor = { argb: TEAL };
  sheet.getRow(1).height = 64;
  const widths = [
    18, 22, 17, 27, 24, 24, 32, 10, 18, 18, 23, 23, 27, 29, 25, 22,
  ];
  widths.forEach((width, i) => {
    sheet.getColumn(i + 1).width = width;
  });
  // Optional seller inputs are collapsed; policy/reference columns remain hidden
  // independently, so expanding an outline does not expose internal fields.
  sheet.properties.outlineLevelCol = 1;
  // ExcelJS emits explicit outlinePr after pageSetUpPr, violating the OOXML
  // sequence and causing Excel to repair/remove this worksheet. Both summary
  // options default to true in Excel, so omit outlinePr and retain the groups.
  for (const col of hasShipPolicy ? [14, 15] : [13, 15, 16]) {
    sheet.getColumn(col).outlineLevel = 1;
    sheet.getColumn(col).hidden = true;
  }
  for (const col of hasShipPolicy ? [16] : [14, 17]) {
    sheet.getColumn(col).outlineLevel = 0;
    sheet.getColumn(col).hidden = true;
  }
  const prompts = [
    'Shop tự đặt mã hoặc lấy từ kênh bán hàng. Lặp cùng mã cho mọi sản phẩm của một đơn. Đơn một sản phẩm có thể để trống.',
    'Bắt buộc ở dòng đầu mỗi đơn. Dòng sản phẩm tiếp theo cùng mã đơn để trống.',
    '10 chữ số bắt đầu bằng 0. Giữ định dạng văn bản. Dòng tiếp theo cùng đơn để trống.',
    'Số nhà, tên đường, tòa nhà. Tỉnh và phường chọn ở hai cột bên cạnh.',
    'Chọn tỉnh/thành phố trước khi chọn phường/xã.',
    'Chọn phường/xã thuộc tỉnh đã chọn. Dòng tiếp theo cùng đơn để trống.',
    'Chọn từ danh sách hoặc gõ mã SKU chính xác. Mỗi SKU một dòng trong một đơn.',
    'Số nguyên từ 1 đến 1.000.000. Không gõ đơn vị hoặc công thức.',
    'Giá bán một sản phẩm. Để trống lấy giá ở San pham. Không có giá thì yêu cầu bổ sung.',
    'Giảm giá của TOÀN ĐƠN, chỉ dòng đầu; để trống = 0. Không vượt tổng tiền hàng.',
    'Tiền hàng đã nhận (kể cả đặt cọc), chỉ dòng đầu; để trống = 0. Không gồm phí ship.',
    'Tổng phí thỏa thuận với khách, chỉ dòng đầu; để trống = 0. Không phải cước ORCA.',
    'Phần phí ship đã nhận, chỉ dòng đầu; để trống = 0. Không vượt tổng phí thỏa thuận.',
    'Có thể để trống: có tổng phí thì khách trả; phí 0 thì shop miễn phí. Miễn phí phải có hai khoản phí = 0.',
    'Tùy chọn. Để trống ORCA lấy tổng tiền hàng trước giảm giá. Không phải giá bán mặc định.',
    'Tùy chọn. Để trống = Excel. Chỉ điền ở dòng đầu mỗi đơn.',
  ];
  if (hasShipPolicy) {
    prompts.splice(
      11,
      3,
      'Chỉ nhập mức phí cho toàn đơn khi chọn Khách trả mức shop đã báo.',
      'Chọn một chính sách ở dòng đầu mỗi mã đơn. Các dòng sản phẩm tiếp theo để trống.',
    );
    sheet.getColumn(13).width = 35;
  }
  const lastInputColumn = hasShipPolicy ? 15 : 16;
  const monetaryColumns = hasShipPolicy
    ? [9, 10, 11, 12, 14]
    : [9, 10, 11, 12, 13, 15];
  for (let col = 1; col <= lastInputColumn; col++) {
    const header = sheet.getCell(1, col);
    header.font = {
      name: 'Arial',
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    header.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    header.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: {
        argb:
          col <= 6
            ? TEAL
            : col <= 9
              ? 'FFB45309'
              : col <= 14
                ? NAVY
                : 'FF64748B',
      },
    };
    header.border = { right: { style: 'thin', color: { argb: 'FFFFFFFF' } } };
  }
  for (let row = 2; row <= 101; row++) {
    sheet.getRow(row).height = 32;
    for (let col = 1; col <= lastInputColumn; col++) {
      const cell = sheet.getCell(row, col);
      cell.font = {
        name: 'Arial',
        size: 11,
        color: { argb: col >= 15 ? 'FF64748B' : INK },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal:
          col === 8 || monetaryColumns.includes(col) ? 'right' : 'left',
        wrapText: true,
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: row % 2 ? 'FFF8FAFC' : 'FFFFFFFF' },
      };
      cell.border = { bottom: { style: 'hair', color: { argb: LINE } } };
      if (col === 8)
        cell.dataValidation = wholeNumber(1, 1000000, prompts[col - 1] ?? '');
      else if (monetaryColumns.includes(col))
        cell.dataValidation = wholeNumber(0, MAX_VND, prompts[col - 1] ?? '');
      else if (!cell.dataValidation?.type)
        cell.dataValidation = {
          type: 'textLength',
          operator: 'lessThanOrEqual',
          formulae: [col === 4 ? 500 : col === 2 ? 150 : col === 7 ? 500 : 100],
          allowBlank: true,
        };
      Object.assign(cell.dataValidation, {
        showInputMessage: true,
        promptTitle: 'Cách điền',
        prompt: prompts[col - 1],
      });
      if (col === 3)
        Object.assign(cell.dataValidation, {
          type: 'custom',
          formulae: [
            `AND(ISTEXT(C${row}),LEN(C${row})=10,LEFT(C${row},1)="0",IFERROR(TEXT(VALUE(C${row}),"0000000000")=C${row},FALSE))`,
          ],
          showErrorMessage: true,
          errorStyle: 'stop',
          errorTitle: 'Số điện thoại chưa đúng',
          error: 'Nhập 10 chữ số bắt đầu bằng 0, giữ ô dạng văn bản.',
        });
    }
  }
  sheet.autoFilter = 'A1:P101';
  sheet.pageSetup = {
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: '1:1',
    printArea: 'A1:P101',
  };
  products.views = [{ state: 'frozen', ySplit: 1, showGridLines: false }];
  products.properties.tabColor = { argb: 'FFB45309' };
  products.getColumn(2).width = 29;
  products.getColumn(2).numFmt = '#,##0';
  products.getColumn(3).hidden = true;
  products.getColumn(1).numFmt = '@';
  products.getRow(1).height = 42;
  for (let col = 1; col <= 2; col++) {
    products.getCell(1, col).font = {
      name: 'Arial',
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    products.getCell(1, col).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: TEAL },
    };
    products.getCell(1, col).alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
  }
  for (let row = 2; row <= products.rowCount; row++) {
    products.getRow(row).height = 30;
    products.getCell(row, 1).font = {
      name: 'Arial',
      size: 11,
      color: { argb: INK },
    };
    products.getCell(row, 2).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFFF4D6' },
    };
    products.getCell(row, 2).dataValidation = wholeNumber(
      0,
      MAX_VND,
      'Giá do shop khai báo, dùng cho các dòng đơn để trống giá bán. Để trống nếu chưa có giá; không tự coi là 0.',
    );
  }
  if (products.rowCount > 1) products.autoFilter = `A1:B${products.rowCount}`;
  addresses.views = [{ state: 'frozen', ySplit: 1, showGridLines: false }];
  addresses.properties.tabColor = { argb: 'FF64748B' };
  addresses.getColumn(2).hidden = true;
  addresses.getRow(1).height = 44;
  addresses.eachRow((row, index) => {
    row.height = index === 1 ? 44 : 26;
    row.eachCell((cell) => {
      cell.font = {
        name: 'Arial',
        size: 11,
        bold: index === 1,
        color: { argb: index === 1 ? 'FFFFFFFF' : INK },
      };
      cell.alignment = { vertical: 'middle', wrapText: index === 1 };
      if (index === 1)
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: TEAL },
        };
    });
  });
}
