import type {
  MobileActorPrincipal,
  MobileAsnLookupResponseDto,
  MobileInspectionSessionDto,
  StartMobileInspectionDto,
} from '../../shared';
import type { AsnLookupService } from './asn-lookup.service';

export interface AsnLookupRoute {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly handler: 'lookup' | 'startInspection';
  readonly routeKind: 'STATIC' | 'DYNAMIC';
}

/**
 * Route tĩnh `/lookup` phải đứng trước route động `/asns/:asnId/...`.
 * C12 dùng danh sách này để dựng router theo đúng thứ tự khai báo.
 */
export const C03_ROUTES: readonly AsnLookupRoute[] = [
  {
    method: 'GET',
    path: '/lookup',
    handler: 'lookup',
    routeKind: 'STATIC',
  },
  {
    method: 'POST',
    path: '/asns/:asnId/start-inspection',
    handler: 'startInspection',
    routeKind: 'DYNAMIC',
  },
] as const;

/**
 * Transport-neutral controller cho C03. Cùng một instance được gọi trực tiếp
 * bởi test harness và có thể được bọc bởi HTTP adapter ở Wave 4.
 */
export class AsnLookupController {
  static readonly routes = C03_ROUTES;

  constructor(private readonly service: AsnLookupService) {}

  lookup(
    actor: MobileActorPrincipal,
    warehouseId: string,
    code: string,
  ): Promise<MobileAsnLookupResponseDto> {
    return this.service.lookupByCode(actor, warehouseId, code);
  }

  startInspection(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    input: StartMobileInspectionDto,
  ): Promise<MobileInspectionSessionDto> {
    return this.service.startInspection(actor, warehouseId, asnId, input);
  }
}
