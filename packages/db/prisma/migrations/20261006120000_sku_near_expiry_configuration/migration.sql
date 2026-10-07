-- SS-1051: warning threshold is separate from minimum outbound shelf life.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE products ADD COLUMN near_expiry_days integer NOT NULL DEFAULT 30;
ALTER TABLE products ADD CONSTRAINT products_near_expiry_days_check CHECK (near_expiry_days >= 0);
COMMIT;
