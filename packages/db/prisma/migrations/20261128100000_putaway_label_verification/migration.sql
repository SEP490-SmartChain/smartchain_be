BEGIN;

CREATE TABLE public.putaway_label_verifications (
 task_id uuid NOT NULL,
 warehouse_id uuid NOT NULL,
 bin_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES public.platform_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 lot_code text NOT NULL,
 bin_barcode text NOT NULL,
 verified_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(task_id,bin_id,lot_code,bin_barcode),
 FOREIGN KEY(task_id,warehouse_id) REFERENCES public.putaway_tasks(id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(bin_id,warehouse_id) REFERENCES public.bin_locations(id,warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

ALTER TABLE public.putaway_label_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.putaway_label_verifications FORCE ROW LEVEL SECURITY;
CREATE POLICY putaway_label_read ON public.putaway_label_verifications FOR SELECT USING (
 current_setting('app.actor_scope',true)='PLATFORM'
 AND current_setting('app.orca_action',true) IN ('putaway.read','putaway.update','inventory.update')
 AND warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_warehouse_allowed(warehouse_id)
 AND EXISTS (SELECT 1 FROM public.putaway_tasks t WHERE t.id=task_id)
);
CREATE POLICY putaway_label_verify ON public.putaway_label_verifications FOR INSERT WITH CHECK (
 current_setting('app.actor_scope',true)='PLATFORM'
 AND current_setting('app.orca_action',true)='putaway.update'
 AND actor_id=nullif(current_setting('app.platform_user',true),'')::uuid
 AND warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_warehouse_allowed(warehouse_id)
 AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER'])
 AND EXISTS (
  SELECT 1 FROM public.putaway_tasks t
  JOIN public.product_lots l ON l.id=t.lot_id
  JOIN public.bin_locations b ON b.id=bin_id AND b.warehouse_id=t.warehouse_id
  JOIN public.warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
  WHERE t.id=task_id AND t.task_kind='INBOUND' AND t.operation_key LIKE 'putaway-plan:%'
   AND t.status IN ('OPEN','ASSIGNED') AND l.lot_code=putaway_label_verifications.lot_code
   AND b.barcode=putaway_label_verifications.bin_barcode AND b.is_active AND z.is_active AND z.zone_type='STORAGE'
 )
);
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='orca_app') THEN
  GRANT SELECT, INSERT ON public.putaway_label_verifications TO orca_app;
 END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='app_user') THEN
  GRANT SELECT, INSERT ON public.putaway_label_verifications TO app_user;
 END IF;
END $$;

CREATE FUNCTION orca_putaway_labels_verified(task_id uuid, bin_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS (
  SELECT 1 FROM public.putaway_label_verifications v
  JOIN public.putaway_tasks t ON t.id=v.task_id
  JOIN public.product_lots l ON l.id=t.lot_id
  JOIN public.bin_locations b ON b.id=v.bin_id AND b.warehouse_id=v.warehouse_id
  WHERE v.task_id=$1 AND v.bin_id=$2 AND v.lot_code=l.lot_code AND v.bin_barcode=b.barcode
 )
$$;

CREATE FUNCTION orca_putaway_require_labels() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.kind='CONFIRM' AND NOT public.orca_putaway_labels_verified(NEW.task_id,
  coalesce(NEW.destination_bin_id,(SELECT to_bin_id FROM public.putaway_tasks WHERE id=NEW.task_id))) THEN
  RAISE EXCEPTION 'Manager label verification is required for this putaway destination' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER orca_putaway_require_labels BEFORE INSERT ON public.putaway_actions
FOR EACH ROW EXECUTE FUNCTION public.orca_putaway_require_labels();

COMMIT;
