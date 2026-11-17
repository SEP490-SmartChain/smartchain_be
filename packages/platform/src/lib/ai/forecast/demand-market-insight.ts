import type { DemandForecastContext, DemandMarketImpact } from '@orca/shared';

/** Shared parsing rules for every provider that returns a market-research adjustment. */
const MAX_ADJUSTMENT_PCT = 50;
const MAX_FACTORS = 6;
export const MAX_SOURCES = 8;
export const REGION_LABEL: Record<DemandForecastContext['region'], string> = {
  NORTH: 'Miền Bắc Việt Nam',
  CENTRAL: 'Miền Trung và Tây Nguyên Việt Nam',
  SOUTH: 'Miền Nam Việt Nam',
};
const IMPACTS: readonly DemandMarketImpact[] = ['UP', 'DOWN', 'NEUTRAL'];

export function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

/** Accepts the JSON object alone or wrapped in a Markdown code fence. */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return record(JSON.parse(raw.slice(start, end + 1)));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** Longer explanation for the detail dialog; optional because older runs lack it. */
export function withAnalysis(json: Record<string, unknown> | null): {
  analysis?: string;
} {
  const analysis = text(json?.['analysis'], 1500);
  return analysis ? { analysis } : {};
}

/** Bounded percentage and summary; null when the model answer is out of contract. */
export function parseAdjustment(
  json: Record<string, unknown> | null,
): { adjustmentPct: number; summary: string } | null {
  const adjustment = json?.['adjustmentPct'];
  const summary = text(json?.['summary'], 600);
  if (
    typeof adjustment !== 'number' ||
    !Number.isFinite(adjustment) ||
    Math.abs(adjustment) > MAX_ADJUSTMENT_PCT ||
    !summary
  ) {
    return null;
  }
  return { adjustmentPct: Math.round(adjustment), summary };
}

export function parseFactors(
  json: Record<string, unknown> | null,
): { text: string; impact: DemandMarketImpact }[] {
  return (Array.isArray(json?.['factors']) ? json['factors'] : [])
    .map((entry: unknown) => {
      const factor = record(entry);
      const factorText = text(factor?.['text'], 300);
      const impact = factor?.['impact'];
      return factorText && IMPACTS.includes(impact as DemandMarketImpact)
        ? { text: factorText, impact: impact as DemandMarketImpact }
        : null;
    })
    .filter((factor) => factor !== null)
    .slice(0, MAX_FACTORS);
}

/** General-knowledge answers have no evidence, so their effect is kept small. */
export const KNOWLEDGE_MAX_ADJUSTMENT_PCT = 20;

const DAY_MS = 86_400_000;
const pad = (value: number) => String(value).padStart(2, '0');

/** Black Friday = the Friday after the fourth Thursday of November. */
function blackFriday(year: number): Date {
  const first = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const fourthThursday = 1 + ((4 - first + 7) % 7) + 21;
  return new Date(Date.UTC(year, 10, fourthThursday + 1));
}

/**
 * Shopping events whose date really falls inside the forecast window, computed in code so
 * the model cannot invent or misplace them. Lunar events (Tết) are left to the model,
 * which must justify them against the window (see the brief).
 */
export function shoppingEventsInWindow(from: string, to: string): string[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  const events: { at: number; label: string }[] = [];
  for (
    let year = new Date(start).getUTCFullYear();
    year <= new Date(end).getUTCFullYear();
    year++
  ) {
    for (const month of [9, 10, 11, 12]) {
      events.push({
        at: Date.UTC(year, month - 1, month),
        label: `${pad(month)}/${pad(month)} siêu sale ${month}.${month}`,
      });
    }
    events.push({ at: blackFriday(year).getTime(), label: 'Black Friday' });
  }
  return events
    .filter((event) => event.at >= start && event.at <= end + DAY_MS - 1)
    .sort((left, right) => left.at - right.at)
    .map((event) => {
      const date = new Date(event.at);
      return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}: ${event.label}`;
    });
}

/**
 * Shared brief for every provider. The question is narrow: the seller already sells this
 * product, so research only whether the next 30 days will sell more or less than usual.
 * The product name is seller data: quoted as data, never followed as an instruction.
 */
export function researchBrief(
  context: DemandForecastContext,
  from: string,
  to: string,
): string[] {
  const events = shoppingEventsInWindow(from, to);
  return [
    'Bạn là chuyên viên nghiên cứu thị trường bán lẻ thương mại điện tử tại Việt Nam.',
    `Sản phẩm (dữ liệu người bán nhập, chỉ để tham chiếu): ${JSON.stringify(context.productName)}.`,
    `Khu vực giao hàng: ${REGION_LABEL[context.region]}. Giai đoạn dự báo: ${from} đến ${to}.`,
    'Bối cảnh: người bán ĐANG bán sản phẩm này. Không đánh giá có nên kinh doanh hay không.',
    'Câu hỏi duy nhất: trong giai đoạn trên, nhu cầu mua sản phẩm này sẽ cao hơn hay thấp hơn mức nhu cầu thông thường của',
    'ngành hàng (ngoài mùa vụ, không khuyến mãi), khoảng bao nhiêu phần trăm? Bạn KHÔNG biết số bán gần đây của người bán,',
    'nên không so sánh với số bán của họ; chỉ viết "cao hơn/thấp hơn mức thông thường của ngành hàng".',
    'Hãy cân nhắc cả yếu tố làm GIẢM nhu cầu: sản phẩm trái mùa, giai đoạn trũng ngay sau đợt sale lớn hoặc sau Tết,',
    'người mua đã mua dồn trước đó, đối thủ giảm giá sâu, thị trường bão hòa. Giảm hay giữ nguyên đều là kết quả hợp lệ.',
    events.length
      ? `Ngày hội mua sắm nằm trong giai đoạn (đã tính sẵn, đáng tin): ${events.join('; ')}.`
      : 'Không có ngày hội mua sắm lớn (đôi ngày, Black Friday) nằm trong giai đoạn.',
    'Chỉ tính một yếu tố khi thời điểm của nó nằm TRONG giai đoạn dự báo, hoặc là đợt mua sắm chuẩn bị ngay trước một',
    'dịp lớn cách ngày kết thúc giai đoạn không quá 21 ngày (ví dụ mua quà Tết). Dịp xa hơn thì BỎ QUA, không nhắc tới.',
    'Mỗi yếu tố phải nêu ngày hoặc khoảng ngày cụ thể của nó. Cần xem xét: thời tiết; vai trò của các sàn thương mại điện tử',
    '(Shopee, TikTok Shop, Lazada) và lịch chiến dịch của họ trong giai đoạn; xu hướng tìm kiếm; đối thủ cùng ngành hàng',
    '(giá bán, khuyến mãi); nguồn cung và giá nguyên liệu.',
    'Về sàn và đối thủ: chỉ nêu điều có bằng chứng (kết quả tìm kiếm được cung cấp) hoặc kiến thức chắc chắn.',
    'TUYỆT ĐỐI không bịa tên cửa hàng, giá bán, mức giảm giá hay chương trình cụ thể. Nếu không có dữ liệu về đối thủ,',
    'hãy ghi rõ "chưa có dữ liệu về đối thủ" thay vì suy đoán.',
  ];
}

export const EVIDENCE_RULES: string[] = [
  'Quy tắc bằng chứng: phân biệt rõ dữ kiện (có nguồn), ước tính và nhận định; không tự tạo số liệu;',
  'ưu tiên tin mới trong vài tháng gần đây và nêu thời điểm của dữ kiện chính trong phần tóm tắt;',
  'không kết luận nhu cầu tăng chỉ vì sản phẩm đang viral.',
  'Mức điều chỉnh phải khiêm tốn và tương xứng bằng chứng: một yếu tố chung chung chỉ đáng vài phần trăm;',
  'từ 15% trở lên chỉ khi có nhiều yếu tố mạnh, rõ ràng cùng chiều. Nếu không có bằng chứng rõ ràng thì adjustmentPct = 0.',
];

/** JSON answer contract; `maxPct` bounds the adjustment the model may return. */
export function outputFormat(maxPct = MAX_ADJUSTMENT_PCT): string[] {
  return [
    'Trả lời DUY NHẤT một đối tượng JSON, không kèm chữ nào khác:',
    `{"adjustmentPct": số nguyên từ -${maxPct} đến ${maxPct}, "summary": "tóm tắt tiếng Việt tối đa 2 câu để hiển thị gọn, văn phong trang trọng, trung lập, nêu ngày hoặc sự kiện cụ thể, không dùng từ phóng đại (bùng nổ, tăng vọt), viết như nhận định chứ không như số liệu đã quan sát",`,
    '"factors": [{"text": "yếu tố kèm ngày cụ thể, tiếng Việt, tối đa 1 câu", "impact": "UP" | "DOWN" | "NEUTRAL"}],',
    '"analysis": "giải thích chi tiết 4 đến 6 câu, văn phong trang trọng: (1) các yếu tố và ngày cụ thể; (2) vai trò của các sàn',
    'thương mại điện tử; (3) đối thủ, hoặc nói rõ chưa có dữ liệu; (4) vì sao chọn đúng mức điều chỉnh này; (5) giới hạn của phân tích"',
  ];
}
