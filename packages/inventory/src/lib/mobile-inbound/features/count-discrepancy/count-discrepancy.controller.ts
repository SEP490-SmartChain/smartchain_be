import type {
  MobileActorPrincipal,
  MobileCountSubmissionResultDto,
  SubmitMobileCountDto,
} from '../../shared';
import type { CountDiscrepancyService } from './count-discrepancy.service';

export interface CountDiscrepancyRoute {
  readonly method: 'POST';
  readonly path: string;
  readonly handler: 'submitCount';
  readonly routeKind: 'DYNAMIC';
}

/**
 * Route động duy nhất của C05. C12 dùng danh sách này để dựng router theo
 * đúng thứ tự khai báo cùng các route C03/C04/C06.
 */
export const C05_ROUTES: readonly CountDiscrepancyRoute[] = [
  {
    method: 'POST',
    path: '/asns/:asnId/submit-count',
    handler: 'submitCount',
    routeKind: 'DYNAMIC',
  },
] as const;

/**
 * Transport-neutral controller cho C05. Cùng một instance được gọi trực tiếp
 * bởi test harness và có thể được bọc bởi HTTP adapter ở Wave 4.
 */
export class CountDiscrepancyController {
  static readonly routes = C05_ROUTES;

  constructor(private readonly service: CountDiscrepancyService) {}

  submitCount(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    input: SubmitMobileCountDto,
  ): Promise<MobileCountSubmissionResultDto> {
    return this.service.submitCount(actor, warehouseId, asnId, input);
  }
}
