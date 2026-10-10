import { Injectable } from '@nestjs/common';
import type { OrcaRlsContext } from '@smartchain/db';

import { asnError } from '../domain/asn.errors';
import type {
  AsnListFilter,
  AsnPage,
  AsnSummary,
  CreateAsnInput,
  CancelAsnInput,
  UpdateAsnInput,
} from '../domain/asn.types';
import { AsnRepository } from '../domain/asn.types';

@Injectable()
export class AsnService {
  constructor(private readonly asns: AsnRepository) {}

  list(filter: AsnListFilter, context: OrcaRlsContext): Promise<AsnPage> {
    return this.asns.list(filter, context);
  }

  skuOptions(filter: AsnListFilter, context: OrcaRlsContext) {
    return this.asns.skuOptions(filter, context);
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
    return this.asns.submit(id, version, context);
  }

  cancel(
    id: string,
    input: CancelAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary> {
    return this.asns.cancel(id, input, context);
  }
}
