-- SS-990: bank receipt dedup evidence belongs to the linked verified seller payment.
-- Preserve reconciliation policies; do not grant finance access to carrier reconciliation resources.
BEGIN;

CREATE FUNCTION orca_bank_notification_allowed(provider_name text, provider_environment text,
 merchant text, transaction_id uuid, operation text) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='PLATFORM'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT'])
  AND current_setting('app.orca_action',true) IN ('finance.read','finance.create')
  AND operation IN ('read','create') AND provider_name='BANK'
  AND (operation='read' OR current_setting('app.orca_action',true)='finance.create')
  AND EXISTS (SELECT 1 FROM public.payment_transactions p
    WHERE p.id=transaction_id AND p.tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
      AND p.provider=provider_name AND p.environment::text=provider_environment AND p.merchant_ref=merchant
      AND p.status='VERIFIED'
      AND (operation='read' OR p.verified_by_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid));
$$;

CREATE POLICY commercial_bank_notification_read ON payment_notifications FOR SELECT
 USING(orca_bank_notification_allowed(provider,environment::text,merchant_ref,payment_transaction_id,'read'));
ALTER POLICY orca_read_guard ON payment_notifications USING(
 orca_resource_allowed('reconciliation',NULL::uuid,NULL::uuid,'read')
 OR orca_bank_notification_allowed(provider,environment::text,merchant_ref,payment_transaction_id,'read'));

CREATE POLICY commercial_bank_notification_create ON payment_notifications FOR INSERT WITH CHECK(
 authenticated AND processing_state='PROCESSED'
 AND orca_bank_notification_allowed(provider,environment::text,merchant_ref,payment_transaction_id,'create'));
ALTER POLICY orca_create_guard ON payment_notifications WITH CHECK(
 orca_resource_allowed('reconciliation',NULL::uuid,NULL::uuid,'create')
 OR (authenticated AND processing_state='PROCESSED'
   AND orca_bank_notification_allowed(provider,environment::text,merchant_ref,payment_transaction_id,'create')));

CREATE FUNCTION orca_bank_notification_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.provider='BANK' AND OLD.processing_state='PROCESSED' THEN
  RAISE EXCEPTION 'Processed bank replay evidence is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_bank_notification_immutable BEFORE UPDATE OR DELETE ON payment_notifications
 FOR EACH ROW EXECUTE FUNCTION orca_bank_notification_immutable();

COMMIT;
