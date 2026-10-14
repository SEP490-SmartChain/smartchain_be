export const WORKER_HEARTBEAT_KEY_PREFIX = 'worker:heartbeat:';
export const SHIPMENT_LABEL_QUEUE = 'q.shipment.label';
export const WORKER_HEARTBEAT_TTL_SECONDS = 30;

export const CARRIER_HEALTH_KEY_PREFIX = 'carrier_health:';
export const CARRIER_HEALTH_STALE_THRESHOLD_MS = 15 * 60 * 1000; // 15 minutes per SRS p.125-126

export function getWorkerHeartbeatKey(workerId: string): string {
  return `${WORKER_HEARTBEAT_KEY_PREFIX}${workerId}`;
}

export function getCarrierHealthKey(carrierId: string): string {
  return `${CARRIER_HEALTH_KEY_PREFIX}${carrierId}`;
}
