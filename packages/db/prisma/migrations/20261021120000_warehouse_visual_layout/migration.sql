BEGIN;
CREATE TABLE warehouse_visual_layouts (
 warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
 revision integer NOT NULL CHECK(revision > 0),
 plan jsonb NOT NULL,
 created_by_platform_user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(warehouse_id, revision)
);
ALTER TABLE warehouse_visual_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_visual_layouts FORCE ROW LEVEL SECURITY;
CREATE POLICY visual_layout_read ON warehouse_visual_layouts FOR SELECT USING (
 warehouse_id = nullif(current_setting('app.warehouse',true),'')::uuid
 AND public.orca_resource_allowed('warehouse_layout',NULL,warehouse_id,'read')
);
CREATE POLICY visual_layout_insert ON warehouse_visual_layouts FOR INSERT WITH CHECK (
 warehouse_id = nullif(current_setting('app.warehouse',true),'')::uuid
 AND created_by_platform_user_id = nullif(current_setting('app.platform_user',true),'')::uuid
 AND public.orca_resource_allowed('warehouse_layout',NULL,warehouse_id,'update')
);
-- Invoker rights: no bypass of catalog row policies. This table cannot move stock.
CREATE FUNCTION orca_visual_layout_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE zone jsonb; other jsonb; bin jsonb; parent jsonb; parent_id uuid; p jsonb;
BEGIN
 IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Visual layout history is immutable' USING ERRCODE='23514'; END IF;
 IF (current_setting('app.actor_scope',true)='PLATFORM'
   AND current_setting('app.orca_action',true)='warehouse_layout.update'
   AND NEW.warehouse_id=nullif(current_setting('app.warehouse',true),'')::uuid
   AND NEW.created_by_platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
   AND public.orca_manager_assignment(NEW.warehouse_id)) IS NOT TRUE THEN
   RAISE EXCEPTION 'Visual layout write requires a live assigned Manager' USING ERRCODE='42501';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('warehouse-visual:'||NEW.warehouse_id::text,0));
 IF NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=NEW.warehouse_id AND ownership_scope='PLATFORM' AND deleted_at IS NULL AND status='ACTIVE')
   OR NEW.revision<>(SELECT coalesce(max(revision),0)+1 FROM public.warehouse_visual_layouts WHERE warehouse_id=NEW.warehouse_id) THEN
   RAISE EXCEPTION 'Visual layout invalid revision or inactive warehouse' USING ERRCODE='23514';
 END IF;
 p=NEW.plan;
 IF jsonb_typeof(p)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(p))<>5
   OR NOT(p ?& ARRAY['schemaVersion','width','depth','zones','bins']) OR p->'schemaVersion'<>'1'::jsonb
   OR NOT(coalesce(p->>'width','') ~ '^[0-9]{1,3}$') OR NOT(coalesce(p->>'depth','') ~ '^[0-9]{1,3}$')
   OR (p->>'width')::int NOT BETWEEN 16 AND 256 OR (p->>'depth')::int NOT BETWEEN 16 AND 256
   OR jsonb_typeof(p->'width')<>'number' OR jsonb_typeof(p->'depth')<>'number'
   OR jsonb_typeof(p->'zones')<>'array' OR jsonb_typeof(p->'bins')<>'array' THEN
   RAISE EXCEPTION 'Visual layout invalid plan shape' USING ERRCODE='23514';
 END IF;
 IF jsonb_array_length(p->'zones')>100 OR jsonb_array_length(p->'bins')>1000 THEN RAISE EXCEPTION 'Visual layout too large' USING ERRCODE='23514'; END IF;
 FOR zone IN SELECT value FROM jsonb_array_elements(p->'zones') LOOP
  IF jsonb_typeof(zone)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(zone))<>5 OR NOT(zone ?& ARRAY['zoneId','x','z','width','depth'])
    OR EXISTS(SELECT 1 FROM jsonb_each(zone) e WHERE e.key<>'zoneId' AND (jsonb_typeof(e.value)<>'number' OR NOT(e.value::text ~ '^[0-9]{1,3}$'))) THEN
    RAISE EXCEPTION 'Visual layout invalid zone' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.warehouse_zones WHERE id=(zone->>'zoneId')::uuid AND warehouse_id=NEW.warehouse_id)
    OR (zone->>'width')::int NOT BETWEEN 3 AND 128 OR (zone->>'depth')::int NOT BETWEEN 3 AND 128
    OR (zone->>'x')::int+(zone->>'width')::int>(p->>'width')::int
    OR (zone->>'z')::int+(zone->>'depth')::int>(p->>'depth')::int THEN
    RAISE EXCEPTION 'Visual layout zone outside warehouse or floor' USING ERRCODE='23514';
  END IF;
  FOR other IN SELECT value FROM jsonb_array_elements(p->'zones') LOOP
   IF other->>'zoneId'<>zone->>'zoneId'
     AND (zone->>'x')::int<(other->>'x')::int+(other->>'width')::int
     AND (zone->>'x')::int+(zone->>'width')::int>(other->>'x')::int
     AND (zone->>'z')::int<(other->>'z')::int+(other->>'depth')::int
     AND (zone->>'z')::int+(zone->>'depth')::int>(other->>'z')::int THEN
     RAISE EXCEPTION 'Visual layout overlapping zones' USING ERRCODE='23514';
   END IF;
  END LOOP;
 END LOOP;
 IF (SELECT count(*) FROM jsonb_array_elements(p->'zones'))<>(SELECT count(DISTINCT value->>'zoneId') FROM jsonb_array_elements(p->'zones'))
   OR (SELECT count(*) FROM jsonb_array_elements(p->'bins'))<>(SELECT count(DISTINCT value->>'binId') FROM jsonb_array_elements(p->'bins')) THEN
   RAISE EXCEPTION 'Visual layout duplicate entity' USING ERRCODE='23514';
 END IF;
 FOR bin IN SELECT value FROM jsonb_array_elements(p->'bins') LOOP
  IF jsonb_typeof(bin)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(bin))<>3 OR NOT(bin ?& ARRAY['binId','x','z'])
    OR EXISTS(SELECT 1 FROM jsonb_each(bin) e WHERE e.key<>'binId' AND (jsonb_typeof(e.value)<>'number' OR NOT(e.value::text ~ '^[0-9]{1,3}$'))) THEN
    RAISE EXCEPTION 'Visual layout invalid bin' USING ERRCODE='23514';
  END IF;
  SELECT zone_id INTO parent_id FROM public.bin_locations WHERE id=(bin->>'binId')::uuid AND warehouse_id=NEW.warehouse_id;
  SELECT value INTO parent FROM jsonb_array_elements(p->'zones') WHERE value->>'zoneId'=parent_id::text;
  IF parent IS NULL OR (bin->>'x')::int>=(parent->>'width')::int OR (bin->>'z')::int>=(parent->>'depth')::int THEN
   RAISE EXCEPTION 'Visual layout bin outside parent zone' USING ERRCODE='23514';
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p->'bins') b JOIN public.bin_locations actual ON actual.id=(b.value->>'binId')::uuid
   GROUP BY actual.zone_id,b.value->>'x',b.value->>'z' HAVING count(*)>1) THEN
   RAISE EXCEPTION 'Visual layout overlapping bins' USING ERRCODE='23514';
 END IF;
 -- Server owns the timestamp, including direct restricted-role inserts.
 NEW.created_at=now();
 RETURN NEW;
END $$;
CREATE TRIGGER visual_layout_guard BEFORE INSERT OR UPDATE OR DELETE ON warehouse_visual_layouts FOR EACH ROW EXECUTE FUNCTION orca_visual_layout_guard();
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_user') THEN GRANT SELECT,INSERT ON warehouse_visual_layouts TO app_user; END IF;
END $$;
COMMIT;
