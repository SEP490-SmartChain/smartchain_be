export enum OrderStatus {
  Received = 'RECEIVED',
  Allocated = 'ALLOCATED',
  Dispatched = 'DISPATCHED',
  InTransit = 'IN_TRANSIT',
  Delivered = 'DELIVERED',
  Cancelled = 'CANCELLED',
  Failed = 'FAILED',
}

export enum ReconciliationFlag {
  Matched = 'MATCHED',
  Overcharged = 'OVERCHARGED',
  Undercharged = 'UNDERCHARGED',
}
