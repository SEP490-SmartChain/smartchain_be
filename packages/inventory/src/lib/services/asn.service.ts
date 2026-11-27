import { Inject, Injectable, Optional } from '@nestjs/common';
import type { OrcaRlsContext } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';

import { asnError } from '../domain/asn.errors';
import type {
  AsnListFilter,
  AsnPage,
  AsnSubmitCheck,
  AsnSummary,
  AsnWarehouseStorageCapacity,
  CreateAsnInput,
  CancelAsnInput,
  UpdateAsnInput,
} from '../domain/asn.types';
import { AsnRepository } from '../domain/asn.types';

@Injectable()
export class AsnService {
  constructor(
    private readonly asns: AsnRepository,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  list(filter: AsnListFilter, context: OrcaRlsContext): Promise<AsnPage> {
    return this.asns.list(filter, context);
  }

  skuOptions(filter: AsnListFilter, context: OrcaRlsContext) {
    return this.asns.skuOptions(filter, context);
  }

  warehouseOptions(filter: AsnListFilter, context: OrcaRlsContext) {
    return this.asns.warehouseOptions(filter, context);
  }

  submitCheck(id: string, context: OrcaRlsContext): Promise<AsnSubmitCheck> {
    return this.asns.submitCheck(id, context);
  }

  async warehouseStorageCapacity(
    warehouseId: string,
    context: OrcaRlsContext,
  ): Promise<AsnWarehouseStorageCapacity> {
    const capacity = await this.asns.warehouseStorageCapacity(
      warehouseId,
      context,
    );
    if (!capacity) {
      throw asnError(
        'WAREHOUSE_NOT_FOUND',
        'Warehouse not found for ASN intake.',
      );
    }
    return capacity;
  }

  async get(id: string, context: OrcaRlsContext): Promise<AsnSummary> {
    const asn = await this.asns.get(id, context);
    if (!asn) throw asnError('NOT_FOUND', 'ASN was not found.');
    return asn;
  }

  create(input: CreateAsnInput, context: OrcaRlsContext): Promise<AsnSummary> {
    return this.asns.create(input, context);
  }

  update(
    id: string,
    input: UpdateAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary> {
    return this.asns.update(id, input, context);
  }

  submit(
    id: string,
    version: number,
    context: OrcaRlsContext,
  ): Promise<AsnSummary> {
    return this.asns.submit(id, version, context).then((summary) => {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `asn-submitted:${summary.id}`,
          topic: 'asn.submitted',
          warehouseId: summary.warehouseId,
          payload: {
            asnId: summary.id,
            asnCode: summary.asnCode,
            warehouseId: summary.warehouseId,
          },
        })
        .catch(() => undefined);
      return summary;
    });
  }

  cancel(
    id: string,
    input: CancelAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary> {
    return this.asns.cancel(id, input, context).then((summary) => {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `asn-cancelled:${summary.id}`,
          topic: 'asn.cancelled',
          warehouseId: summary.warehouseId,
          payload: {
            asnId: summary.id,
            asnCode: summary.asnCode,
            warehouseId: summary.warehouseId,
          },
        })
        .catch(() => undefined);
      return summary;
    });
  }
}
