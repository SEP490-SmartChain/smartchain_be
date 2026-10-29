-- Separate commit boundary: the following migration may safely use this value.
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'COMPLETED_WITH_EXCEPTION';
