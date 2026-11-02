import { PassThrough, Readable } from 'node:stream';
import ExcelJS from 'exceljs';

describe('ExcelJS archive dependency compatibility', () => {
  it.each([true, false])(
    'round-trips streamed XLSX without losing Unicode or exact money (shared strings: %s)',
    async (useSharedStrings) => {
      const stream = new PassThrough();
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      const writer = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream,
        useSharedStrings,
        useStyles: true,
      });
      const sheet = writer.addWorksheet('Hàng hoàn');
      const rows = [
        ['SKU', 'Lý do', 'Số tiền VND'],
        ['CA-PHE-250', 'Thu hồi lô gốc', '99999999999999999999'],
        ['TRA-100', 'Kiểm tra bao bì', '0'],
      ];
      for (const values of rows) sheet.addRow(values).commit();
      sheet.commit();
      await writer.commit();
      const bytes = Buffer.concat(chunks);
      expect(bytes.subarray(0, 2).toString()).toBe('PK');

      const document = new ExcelJS.Workbook();
      await document.xlsx.read(Readable.from([bytes]));
      const loaded = new ExcelJS.Workbook();
      await loaded.xlsx.load(Uint8Array.from(bytes).buffer);
      for (const workbook of [document, loaded]) {
        const restored = workbook.getWorksheet('Hàng hoàn');
        expect(restored?.name).toBe('Hàng hoàn');
        const recovered: unknown[] = [];
        restored?.eachRow((row) =>
          recovered.push(
            Array.isArray(row.values) ? row.values.slice(1) : row.values,
          ),
        );
        expect(recovered).toEqual(rows);
        expect(restored?.getCell('B2').value).toBe('Thu hồi lô gốc');
        expect(restored?.getCell('C2').value).toBe('99999999999999999999');
      }
    },
  );
});
