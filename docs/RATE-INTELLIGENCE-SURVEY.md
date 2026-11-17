# Rate Intelligence survey

Survey baseline for SS-1268 Rate Intelligence. This records the repository and provider-documentation findings before implementation; it is not a claim that external carrier APIs are already connected.

## Existing ORCA capabilities

- `@orca/rating` calculates purchase freight from versioned carrier rate cards and keeps seller tariffs separate. It handles chargeable weight and service eligibility. It currently does not call carrier pricing APIs.
- `@orca/rules` evaluates typed ALLOCATION/CARRIER policies and owns draft, publish, disable, and rollback. `POST /api/v1/rules/simulate` previews the current published rules or a saved version. The simulator accepts explicit synthetic inputs and performs no live tariff lookup or mutation.
- `@orca/allocation` records warehouse allocation decisions. Carrier selection/rating/booking is a distinct later dispatch concern; booking must remain after PACKED.
- Prisma already has platform-owned carriers, carrier services, zones, carrier rate cards, routing rules/versions, dispatch decisions, carrier endpoints, and platform carrier accounts. These are reusable. New intelligence tables should reference these records instead of duplicating master data.
- `CarrierEndpointResolver` checks `carrier_endpoints` by carrier and `DeploymentEnvironment`, then falls back to `CARRIER_DEFAULT_ENDPOINTS`. The resolver is the existing endpoint path to reuse; integration must fail closed for an absent or mismatched environment and must not accept a base URL from an API request.
- Existing rate card rows are versioned by effective date and weight bands. New observations need provenance and immutable history; do not overwrite a published rate card or retroactively reprice a dispatch.

## Traceability

- Report3 UC-94 covers carrier purchase rate cards and volume tiers; UC-95 covers purchase freight calculation; UC-96/97 cover carrier routing rule creation and version publishing/rollback; UC-98 covers simulation; UC-102 covers tracking events. These provide the nearest baseline capabilities.
- The proposed scheduled rate collection, change alerts, optimization proposal, and approval workflow are not identified as a distinct use case in the traceability table. Treat them as an implementation extension supporting UC-94/96/97/98 and get mentor confirmation before presenting them as explicit SRS requirements.
- BR-25 governs deterministic rule precedence. BR-34 requires effective-time pricing and immutable pricing evidence. BR-46/NFR-15 require core operation independent of n8n. Existing dispatch boundaries require carrier booking only after PACKED.
- Performance analysis based on actual tracking should be deferred until there is enough reliable tracking history; rate and policy changes can be delivered without claiming a performance optimizer.

## Volumetric divisor finding

The divisor is already stored per `CarrierService` and rate-card calculations check the policy against that service. However, a global default remains in `smartchain_fe/src/lib/volumetricWeight.ts` and there are UI defaults of 5000 in `CarrierManagementForms.tsx`, `FreightTariffEditor.tsx`, and the synthetic rule projection editor. This is a separate cross-cutting behavior change: remove global assumptions only after ensuring every parcel rating path obtains a carrier/service-specific divisor. Keep this explicit in implementation acceptance and avoid changing historical calculation snapshots.

## Carrier API findings

| Carrier      | Official price lookup evidence                                                                                                                                                                                                                                                                         | Environment evidence                                                                                                                                                                                                                         | Survey conclusion                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GHN          | Official fee endpoint is `POST /shiip/public-api/v2/shipping-order/fee`; required inputs include service type, destination district/ward, and weight; optional dimensions, COD and declared value; response returns total and fee components. The official portal also documents a lead-time endpoint. | Official portal documents Staging `https://dev-online-gateway.ghn.vn` and Production `https://online-gateway.ghn.vn`.                                                                                                                        | Fee lookup and a staging environment are documented. Credentials and service/address mappings are required. Do not create waybills in the collector.    |
| GHTK         | Official OpenAPI documents `GET /services/shipment/fee` with pickup/delivery province and ward, weight in grams, optional value/transport/tags; response includes fee, insurance, delivery eligibility and extra fees.                                                                                 | Repository integration note lists staging and production hosts. Official public fee documentation shows a production-style API host; sandbox access and credential availability must be confirmed with GHTK before enabling live collection. | A fee lookup is documented, but the availability/behavior of partner sandbox must be verified using issued partner credentials.                         |
| Viettel Post | Official partner portal provides an API document catalog and integration onboarding. The partner help page documents development and production base URLs. A publicly accessible official fee endpoint contract, payload, response, and delivery-time fields were not verified during this survey.     | Official portal documents `partnerdev.viettelpost.vn` for development and `partner.viettelpost.vn` for production.                                                                                                                           | Do not implement a connector from third-party examples. Obtain the official API document/account from Viettel Post and verify fee lookup support first. |

No website scraping is planned. Sources are carrier APIs with authorized credentials and contract tariff CSV imports. An API quote is an observation for a representative request; it is not necessarily a complete purchasable rate card. Preserve source, environment, request dimensions, observation time, and response fee components so the UI does not misrepresent quotes as a full carrier tariff.

## Official references

- GHN fee API: https://developer.ghn.vn/vi/docs/order/calculate-fee
- GHN API environments: https://developer.ghn.dev/en/docs/getting-started/overview
- GHTK fee API: https://api.ghtk.vn/docs/submit-order/calculate-shipping-fee/
- GHTK current public Express price page: https://ghtk.vn/dich-vu-giao-hang/giao-hang-tan-noi-express/bang-gia-dich-vu-express-ap-dung-tu-01-12-2025/
- Viettel Post integration guide: https://partner2.viettelpost.vn/document/detail-instructions
- Viettel Post environment parameters: https://partner2.viettelpost.vn/document/environment-parameter

## Implementation boundary

Milestone 1 can safely deliver immutable contract CSV import and rate history. API collectors should be activated carrier-by-carrier only after credential and sandbox contracts are verified. Never silently fall back from SANDBOX to PRODUCTION. The optimizer must call `@orca/rating` for freight arithmetic and `@orca/rules` for saved rule lifecycle/simulation; it must not implement a competing freight formula or mutate rules without an authorized approval flow.

The pasted plan's seed references GHTK rates effective 2025-12-01. On 2026-11-03, GHTK's official page advertises a newer Express price effective 2026-09-22. It lists 10% fuel surcharge for Express/Xfast, a 6000 volumetric divisor for Express and 4000 for bulky goods; Express parcels are under 20 kg and each dimension is at most 100 cm. The older seed is stale and incomplete, and must not be imported as current. A usable GHTK sample needs the newer tariff, surcharge policy, and correct service-specific divisor, all marked as sample/reference data.
