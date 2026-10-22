BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE seller_withdrawal_addresses (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id), recipient_name text NOT NULL CHECK(length(recipient_name) BETWEEN 1 AND 150),
 recipient_phone text NOT NULL CHECK(recipient_phone~'^0[0-9]{9}$'),address text NOT NULL CHECK(length(address) BETWEEN 5 AND 500),
 province_code text NOT NULL,ward_code text NOT NULL,version integer NOT NULL DEFAULT 1 CHECK(version>0),
 updated_by_user_id uuid NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,updated_by_user_id) REFERENCES users(tenant_id,id)
);
ALTER TABLE orders ADD COLUMN withdrawal_address_version integer CHECK(withdrawal_address_version>0);
CREATE FUNCTION orca_withdrawal_scope(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT current_setting('app.actor_scope',true)='TENANT'
 AND current_setting('app.orca_action',true) IN ('withdrawal.create','withdrawal.update')
 AND nullif(current_setting('app.platform_user',true),'') IS NULL
 AND nullif(current_setting('app.api_key_id',true),'') IS NULL
 AND nullif(current_setting('app.system_job',true),'') IS NULL
 AND (seller IS NULL OR seller::text=current_setting('app.current_tenant',true))
 AND public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
 AND EXISTS(SELECT 1 FROM public.tenants t WHERE t.id::text=current_setting('app.current_tenant',true)
 AND t.deleted_at IS NULL AND t.status::text IN ('ACTIVE','SUSPENDED') AND t.service_status::text IN ('ACTIVE','SUSPENDED'))
$$;
CREATE OR REPLACE FUNCTION orca_stock_pickable(stock uuid,seller uuid,warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT (public.orca_allocation_scope(seller,warehouse) OR public.orca_withdrawal_scope(seller) OR
  (current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true)='inventory.update'
   AND warehouse=nullif(current_setting('app.warehouse',true),'')::uuid AND public.orca_warehouse_allowed(warehouse)
   AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF'])))
 AND EXISTS(SELECT 1 FROM public.inventory_stocks s WHERE s.id=stock AND s.tenant_id=seller AND s.warehouse_id=warehouse)
 AND NOT EXISTS(SELECT 1 FROM public.cycle_count_lines line JOIN public.cycle_counts c ON c.id=line.cycle_count_id
  WHERE line.stock_id=stock AND line.tenant_id=seller AND line.warehouse_id=warehouse AND c.status<>'POSTED' AND c.movement_cutoff_ref LIKE 'pick-short:%')
$$;
DO $$ DECLARE definition text; BEGIN
 definition=pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure);
 EXECUTE replace(definition,'CREATE OR REPLACE FUNCTION public.orca_resource_allowed(','CREATE FUNCTION public.orca_resource_allowed_before_withdrawal(');
END $$;
CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text,seller uuid,warehouse uuid,operation text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF current_setting('app.orca_action',true) IN ('withdrawal.create','withdrawal.update') THEN
  RETURN public.orca_withdrawal_scope(seller) AND (
   (resource IN ('withdrawal','orders') AND current_setting('app.orca_action',true)='withdrawal.create' AND operation IN ('read','create'))
   OR (resource='outbox' AND operation='create')
   OR (resource='withdrawal_address' AND operation IN ('read','create','update'))
   OR (resource IN ('inventory','catalog','lot','warehouse') AND current_setting('app.orca_action',true)='withdrawal.create' AND operation='read'));
 END IF;
 RETURN public.orca_resource_allowed_before_withdrawal(resource,seller,warehouse,operation);
END $$;
ALTER TABLE seller_withdrawal_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE seller_withdrawal_addresses FORCE ROW LEVEL SECURITY;
CREATE POLICY withdrawal_address ON seller_withdrawal_addresses USING(public.orca_withdrawal_scope(tenant_id)) WITH CHECK(public.orca_withdrawal_scope(tenant_id) AND current_setting('app.orca_action',true)='withdrawal.update');
CREATE POLICY withdrawal_address_guard ON seller_withdrawal_addresses AS RESTRICTIVE USING(public.orca_withdrawal_scope(tenant_id)) WITH CHECK(public.orca_withdrawal_scope(tenant_id) AND current_setting('app.orca_action',true)='withdrawal.update');
GRANT SELECT,INSERT,UPDATE ON seller_withdrawal_addresses TO app_user;
CREATE FUNCTION orca_withdrawal_eligible(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.orca_withdrawal_scope(seller) AND EXISTS(
  SELECT 1 FROM public.tenants t JOIN public.seller_contracts c ON c.id=t.current_contract_id AND c.tenant_id=t.id
  WHERE t.id=seller AND c.status::text IN ('CONFIRMED','TERMINATING') AND c.effective_from<=current_date
  AND (c.status::text='TERMINATING' OR c.effective_to IS NULL OR c.effective_to>=current_date))
 AND coalesce((SELECT sum(e.signed_amount_vnd) FROM public.seller_ledger_entries e
  WHERE e.tenant_id=seller AND e.account_kind::text='OPERATING' AND e.effective_at<=now()),0)>=0
$$;
REVOKE ALL ON FUNCTION orca_withdrawal_eligible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_withdrawal_eligible(uuid) TO app_user;
CREATE FUNCTION orca_withdrawal_order_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a public.seller_withdrawal_addresses;
BEGIN
 IF current_setting('app.orca_action',true) IN ('withdrawal.create','withdrawal.update') THEN
  IF current_setting('app.orca_action',true)<>'withdrawal.create' OR NEW.kind::text<>'WITHDRAWAL'
   OR NEW.cod_amount<>0 OR NEW.customer_shipping_fee<>0 OR NEW.shipping_fee_payer::text<>'SENDER'
   OR NEW.requested_warehouse_id IS NULL OR NEW.requested_lot_id IS NULL OR NEW.status::text<>'VALIDATED'
   OR NOT public.orca_withdrawal_eligible(NEW.tenant_id)
  THEN RAISE EXCEPTION 'Invalid withdrawal admission' USING ERRCODE='42501'; END IF;
  SELECT * INTO a FROM public.seller_withdrawal_addresses WHERE tenant_id=NEW.tenant_id;
  IF a.tenant_id IS NULL OR (NEW.withdrawal_address_version,NEW.recipient_name,NEW.recipient_phone,NEW.recipient_address,NEW.to_province_code,NEW.to_ward_code)
   IS DISTINCT FROM (a.version,a.recipient_name,a.recipient_phone,a.address,a.province_code,a.ward_code)
  THEN RAISE EXCEPTION 'Registered withdrawal address required' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER withdrawal_order_guard BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION orca_withdrawal_order_guard();
COMMIT;
