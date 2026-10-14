import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import { DispatchRepository, RedisCarrierBreaker } from '@smartchain/dispatch';

@Controller('v1/platform/integrations/carrier-breakers')
@ApiTags('Carrier integration health')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN', 'OPS_DISPATCHER')
export class CarrierBreakersController {
  constructor(
    private readonly repository: DispatchRepository,
    private readonly breaker: RedisCarrierBreaker,
  ) {}
  @Get()
  @ApiOperation({
    summary:
      'Read real account/environment breaker state, separately from carrier probes',
  })
  async list(@CurrentUser() actor: AuthPrincipal) {
    const rows = await this.repository.breakerDirectory(
      orcaDatabaseContext(actor, 'integration_health.read'),
    );
    return Promise.all(
      rows.map(async (row) => {
        try {
          return {
            ...row,
            available: true,
            ...(await this.breaker.read(row.account_id, row.environment)),
          };
        } catch {
          return {
            ...row,
            available: false,
            state: null,
            openUntil: null,
            failures: null,
          };
        }
      }),
    );
  }
}
