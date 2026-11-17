import type {
  ConfirmMobileVideoResponseDto,
  MobileActorPrincipal,
  PresignMobileVideoDto,
  PresignMobileVideoResponseDto,
} from '../../shared';
import type {
  MobileVideoEvidenceSummaryDto,
  VideoEvidenceService,
} from './video-evidence.service';

export interface VideoEvidenceRoute {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly handler: 'presign' | 'confirm' | 'list';
  readonly routeKind: 'STATIC' | 'DYNAMIC';
}

/**
 * Route tĩnh `/evidence/presign` phải đứng trước route động
 * `/evidence/:evidenceId/confirm`. C12 dựng router theo đúng thứ tự khai báo.
 */
export const C04_ROUTES: readonly VideoEvidenceRoute[] = [
  {
    method: 'POST',
    path: '/asns/:asnId/evidence/presign',
    handler: 'presign',
    routeKind: 'STATIC',
  },
  {
    method: 'POST',
    path: '/asns/:asnId/evidence/:evidenceId/confirm',
    handler: 'confirm',
    routeKind: 'DYNAMIC',
  },
  {
    method: 'GET',
    path: '/asns/:asnId/evidence',
    handler: 'list',
    routeKind: 'DYNAMIC',
  },
] as const;

/**
 * Transport-neutral controller cho C04. Cùng một instance được gọi trực tiếp
 * bởi test harness và có thể được bọc bởi HTTP adapter ở Wave 4.
 */
export class VideoEvidenceController {
  static readonly routes = C04_ROUTES;

  constructor(private readonly service: VideoEvidenceService) {}

  presign(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    input: PresignMobileVideoDto,
  ): Promise<PresignMobileVideoResponseDto> {
    return this.service.presign(actor, warehouseId, asnId, input);
  }

  confirm(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    evidenceId: string,
  ): Promise<ConfirmMobileVideoResponseDto> {
    return this.service.confirm(actor, warehouseId, asnId, evidenceId);
  }

  list(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
  ): Promise<readonly MobileVideoEvidenceSummaryDto[]> {
    return this.service.list(actor, warehouseId, asnId);
  }
}
