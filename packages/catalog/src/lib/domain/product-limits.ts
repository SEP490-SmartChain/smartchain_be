/** SRS Report 3 §3.9.1: mô tả sản phẩm tối đa 255 ký tự. */
export const PRODUCT_NAME_MAX_LENGTH = 255;
/** SRS Report 3 §3.9.1: cân nặng thực tối đa 100 kg, lưu bằng gram. */
export const PRODUCT_MAX_WEIGHT_G = 100_000;
/** SRS Report 3 §3.9.1: mỗi cạnh tối đa 200 cm. */
export const PRODUCT_MAX_DIMENSION_CM = 200;
/** Giới hạn phần nguyên của cột `declared_value` DECIMAL(14, 2). */
export const PRODUCT_MAX_DECLARED_VALUE = 999_999_999_999;
/** Cột kích thước là DECIMAL(8, 2). */
export const DIMENSION_DECIMAL_PLACES = 2;

export const PRODUCT_SKU_MAX_LENGTH = 100;
export const DANGEROUS_GOODS_CODE_MAX_LENGTH = 50;
/**
 * FE-23: số SKU tối đa mỗi lần ERP gọi đồng bộ. 100 SKU (~35 KB) nằm gọn trong
 * giới hạn body JSON 100 KB mặc định và giữ transaction ngắn; ERP lớn hơn chia
 * thành nhiều lần gọi.
 */
export const PRODUCT_SYNC_MAX_ITEMS = 100;
