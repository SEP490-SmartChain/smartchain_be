-- SS-1022 invoice workers create documents and obligations, not payment evidence.
-- Receipt/allocation projections run under the authenticated human read scope.
-- Correct the earlier billing-cycle grant additively; preserve migration history.
BEGIN;
REVOKE SELECT ON public.payment_transactions, public.payment_allocations FROM orca_worker_app;
COMMIT;
