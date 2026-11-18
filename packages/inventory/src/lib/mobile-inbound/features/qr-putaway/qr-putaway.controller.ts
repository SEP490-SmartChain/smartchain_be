import type {
  ConfirmMobilePutawayDto,
  MobileActorPrincipal,
  MobileBinLookupResponseDto,
  MobilePutawayCompletionDto,
} from '../../shared';
import type { QrPutawayService } from './qr-putaway.service';

export interface QrPutawayRoute {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly handler: 'lookupBin' | 'confirmPutaway';
  readonly routeKind: 'STATIC' | 'DYNAMIC';
}

/**
 * Route tĩnh `/bins/lookup` phải đứng trước route động `/asns/:asnId/...`.
 * C12 dùng danh sách này để dựng router theo đúng thứ tự khai báo.
 */
export const C06_ROUTES: readonly QrPutawayRoute[] = [
  {
    method: 'GET',
    path: '/bins/lookup',
    handler: 'lookupBin',
    routeKind: 'STATIC',
  },
  {
    method: 'POST',
    path: '/asns/:asnId/confirm-putaway',
    handler: 'confirmPutaway',
    routeKind: 'DYNAMIC',
  },
] as const;

/**
 * Transport-neutral controller cho C06. Cùng một instance được gọi trực tiếp
 * bởi test harness và có thể được bọc bởi HTTP adapter ở Wave 4.
 */
export class QrPutawayController {
  static readonly routes = C06_ROUTES;

  constructor(private readonly service: QrPutawayService) {}

  lookupBin(
    actor: MobileActorPrincipal,
    warehouseId: string,
    scannedCode: string,
  ): Promise<MobileBinLookupResponseDto> {
    return this.service.lookupBin(actor, warehouseId, scannedCode);
  }

  confirmPutaway(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    input: ConfirmMobilePutawayDto,
  ): Promise<MobilePutawayCompletionDto> {
    return this.service.confirmPutaway(actor, warehouseId, asnId, input);
  }
}
