import type {
  ProductSyncChanges,
  ProductSyncItem,
  ProductSyncSnapshot,
} from './product.types';

type DecimalField = 'lengthCm' | 'widthCm' | 'heightCm' | 'declaredValue';
type ExactField = Exclude<
  keyof ProductSyncChanges,
  DecimalField | 'dangerousGoodsCode'
>;

const DECIMAL_FIELDS: readonly DecimalField[] = [
  'lengthCm',
  'widthCm',
  'heightCm',
  'declaredValue',
];
const EXACT_FIELDS: readonly ExactField[] = [
  'name',
  'weightG',
  'isActive',
  'isFragile',
  'containsLiquid',
  'containsBattery',
  'isMagnetic',
  'isDangerousGoods',
];

/**
 * Thuộc tính cần ghi để SKU đang lưu khớp dữ liệu ERP, hoặc `null` nếu không
 * có gì đổi. Trả `null` để không đẩy `updatedAt` khi ERP gửi lại nguyên danh
 * mục — nếu không, màn Edit SKU (FE-21) sẽ báo 409 dù không ai sửa gì.
 *
 * Thuộc tính tuỳ chọn ERP không gửi (`undefined`) bị bỏ qua để không xoá cờ
 * Tenant Admin đã đặt. DTO giới hạn số thập phân tối đa 2 chữ số, nên so sánh
 * dạng `toFixed(2)` với cột DECIMAL(_, 2) là chính xác.
 */
export function diffProductSync(
  current: ProductSyncSnapshot,
  incoming: ProductSyncItem,
): ProductSyncChanges | null {
  const changes: Record<string, unknown> = {};

  for (const field of EXACT_FIELDS) {
    const value = incoming[field];
    if (value !== undefined && value !== current[field]) changes[field] = value;
  }
  for (const field of DECIMAL_FIELDS) {
    if (incoming[field].toFixed(2) !== current[field])
      changes[field] = incoming[field];
  }
  if (
    incoming.dangerousGoodsCode !== undefined &&
    incoming.dangerousGoodsCode !== current.dangerousGoodsCode
  )
    changes['dangerousGoodsCode'] = incoming.dangerousGoodsCode;

  // Mỗi khoá chỉ được gán giá trị lấy từ đúng field đó của `incoming`, nên
  // object khớp `ProductSyncChanges`; TypeScript không suy được điều này khi
  // gán qua khoá dạng union nên phải ép kiểu tại đây.
  return Object.keys(changes).length === 0
    ? null
    : (changes as ProductSyncChanges);
}
