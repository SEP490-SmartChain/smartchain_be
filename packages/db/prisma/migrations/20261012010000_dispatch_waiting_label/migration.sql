-- Enum additions commit independently before use in later migrations.
ALTER TYPE "FulfillmentOrderStatus" ADD VALUE IF NOT EXISTS 'PACKED_AWAITING_LABEL';
