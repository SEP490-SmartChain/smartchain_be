import { Injectable } from '@nestjs/common';
import {
  CarrierSimulationPort,
  invalidSimulationInput,
  simulationArray,
  simulationBoolean,
  simulationInteger,
  simulationMoney,
  simulationObject,
  simulationText,
  simulationUnique,
  type CarrierSimulationProjection,
} from '@orca/shared';

import {
  calculateFreight,
  parsePolicy,
  validateBands,
} from '../domain/freight';

/** Caller-supplied tariff snapshots only: no tariff/credential/contract reads or provider calls. */
@Injectable()
export class CarrierSimulationService extends CarrierSimulationPort {
  override preview(
    input: unknown,
    orderedServiceIds: readonly string[],
  ): CarrierSimulationProjection {
    const value = simulationObject(input, [
      'measurements',
      'direction',
      'declaredValueVnd',
      'tariffs',
    ]);
    const raw = simulationObject(value['measurements'], [
      'weightGram',
      'lengthCm',
      'widthCm',
      'heightCm',
    ]);
    const measurements = {
      weightGram: simulationInteger(raw['weightGram'], 1, 2_147_483_647),
      lengthCm: simulationText(raw['lengthCm']),
      widthCm: simulationText(raw['widthCm']),
      heightCm: simulationText(raw['heightCm']),
    };
    if (value['direction'] !== 'OUTBOUND' && value['direction'] !== 'RETURN')
      return invalidSimulationInput();
    const direction = value['direction'];
    const declaredValueVnd = simulationMoney(value['declaredValueVnd']);
    const tariffs = simulationArray(value['tariffs'], 11).map((entry) => {
      const row = simulationObject(entry, [
        'serviceId',
        'version',
        'eligible',
        'policy',
        'bands',
      ]);
      const serviceId = simulationText(row['serviceId']).toLowerCase();
      if (!orderedServiceIds.includes(serviceId))
        return invalidSimulationInput();
      const policy = parsePolicy(
        simulationObject(row['policy'], [
          'version',
          'divisor',
          'roundingGram',
          'returnFeeVnd',
          'declaredValuePpm',
        ]),
      );
      simulationMoney(policy.returnFeeVnd);
      simulationInteger(policy.divisor, 1, 1_000_000);
      simulationInteger(policy.roundingGram, 1, 2_147_483_647);
      const bands = simulationArray(row['bands'], 100).map((entry) => {
        const band = simulationObject(entry, [
          'minWeightG',
          'maxWeightG',
          'includedWeightG',
          'stepWeightG',
          'basePriceVnd',
          'stepPriceVnd',
        ]);
        return {
          minWeightG: simulationInteger(band['minWeightG'], 0, 2_147_483_647),
          maxWeightG:
            band['maxWeightG'] === null
              ? null
              : simulationInteger(band['maxWeightG'], 1, 2_147_483_647),
          includedWeightG: simulationInteger(
            band['includedWeightG'],
            1,
            2_147_483_647,
          ),
          stepWeightG: simulationInteger(band['stepWeightG'], 1, 2_147_483_647),
          basePriceVnd: simulationMoney(band['basePriceVnd']),
          stepPriceVnd: simulationMoney(band['stepPriceVnd']),
        };
      });
      validateBands(bands, false);
      return {
        serviceId,
        version: simulationText(row['version']),
        eligible: simulationBoolean(row['eligible']),
        policy,
        bands,
      };
    });
    simulationUnique(tariffs.map((row) => row.serviceId));
    // Validate parcel dimensions even when every service is unavailable.
    if (
      !['lengthCm', 'widthCm', 'heightCm'].every((key) => {
        const dimension = raw[key];
        return (
          typeof dimension === 'string' &&
          /^\d{1,6}(\.\d{1,2})?$/.test(dimension) &&
          Number(dimension) > 0
        );
      })
    )
      return invalidSimulationInput();
    const candidates = orderedServiceIds.map(
      (serviceId): CarrierSimulationProjection['candidates'][number] => {
        const tariff = tariffs.find((row) => row.serviceId === serviceId);
        const unavailable = (
          reason: string,
        ): CarrierSimulationProjection['candidates'][number] => ({
          serviceId,
          status: 'UNAVAILABLE',
          reason,
          tariffVersion: tariff?.version ?? null,
          roundedWeightG: null,
          totalVnd: null,
        });
        if (!tariff) return unavailable('MISSING_TARIFF');
        if (!tariff.eligible)
          return unavailable('SIMULATED_SERVICE_UNAVAILABLE');
        for (const band of tariff.bands) {
          // Same weight/interval/declared-value arithmetic as operational rating.
          try {
            const quote = calculateFreight(
              measurements,
              band,
              tariff.policy,
              direction,
              declaredValueVnd,
            );
            return {
              serviceId,
              status: 'QUOTED',
              reason: null,
              tariffVersion: tariff.version,
              roundedWeightG: quote.roundedWeightGram,
              totalVnd: quote.totalVnd,
            };
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !('code' in error) ||
              error.code !== 'RATING.MISSING_BAND'
            )
              throw error;
          }
        }
        return unavailable('MISSING_BAND');
      },
    );
    return {
      basis: 'SIMULATED_INPUT',
      selectedServiceId:
        candidates.find((row) => row.status === 'QUOTED')?.serviceId ?? null,
      candidates,
    };
  }
}
