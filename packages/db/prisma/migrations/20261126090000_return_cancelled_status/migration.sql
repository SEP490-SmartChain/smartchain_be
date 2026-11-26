-- Separate migration: ADD VALUE cannot be used by statements in the same transaction.
ALTER TYPE "ReturnStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
