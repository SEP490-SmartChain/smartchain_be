-- SS-1317 / UC-70 (BR-12/13/46): publish authorized available stock of each seller SKU to connected
-- sales channels through the outbox and the existing signed fanout (n8n WF-08 edge).
-- * Available = SELLABLE, unreserved quantity in LOT_BIN positions of eligible lots/bins/active
--   platform warehouses, with the SKU's minimum outbound shelf life — the same predicate as the seller
--   stock summary (P3). On-hand, quarantine, receiving and blocked stock are never published.
-- * One version per seller × SKU, incremented inside the same transaction as the outbox row, so a
--   replayed/late event can never replace newer channel data and a crash never skips a version.
-- * Only sellers with an active endpoint subscribed to the topic are computed; core stock writes are
--   untouched, so a channel or n8n outage cannot affect intake, allocation or pick/pack (NFR-15).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE channel_stock_publications (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  product_id UUID NOT NULL,
  available_qty INTEGER NOT NULL CHECK (available_qty >= 0),
  version BIGINT NOT NULL CHECK (version >= 1),
  published_at TIMESTAMPTZ(6) NOT NULL,
  last_event_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, product_id),
  CONSTRAINT channel_stock_publications_product_fkey FOREIGN KEY (tenant_id, product_id)
    REFERENCES products(tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE channel_stock_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_stock_publications FORCE ROW LEVEL SECURITY;

-- Deduplicate one outbox event per seller × SKU × version, even under a concurrent second worker.
CREATE UNIQUE INDEX outbox_stock_available_version_key
  ON outbox_events(tenant_id, aggregate_id, ((payload->'payload'->>'version')))
  WHERE type='stock.available_changed';

CREATE FUNCTION orca_channel_stock_publish(p_now timestamptz, p_limit integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c record; next_version bigint; event_id uuid; published integer:=0; stamp text;
BEGIN
 IF session_user<>'orca_worker_app'
  OR current_setting('app.actor_scope',true) IS DISTINCT FROM 'SYSTEM'
  OR current_setting('app.system_job',true) IS DISTINCT FROM 'channel_stock_sync'
  OR nullif(current_setting('app.job_id',true),'') IS NULL
  OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL
  OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL
  OR p_now IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN
  RAISE EXCEPTION 'Invalid channel stock context' USING ERRCODE='42501';
 END IF;
 stamp:=to_char(p_now AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
 FOR c IN
  WITH subscribed AS (
   SELECT DISTINCT e.tenant_id FROM public.webhook_endpoints e
   WHERE e.is_active AND e.deleted_at IS NULL AND 'stock.available_changed'=ANY(e.event_types)
  ), current_available AS (
   SELECT p.tenant_id, p.id AS product_id, p.sku,
    coalesce((SELECT sum(s.available_qty) FROM public.inventory_stocks s
      JOIN public.warehouses w ON w.id=s.warehouse_id
      JOIN public.product_lots l ON l.id=s.lot_id AND l.tenant_id=s.tenant_id
      JOIN public.bin_locations b ON b.id=s.bin_id AND b.warehouse_id=s.warehouse_id
      JOIN public.warehouse_zones z ON z.id=b.zone_id
      WHERE s.tenant_id=p.tenant_id AND s.product_id=p.id
       AND s.position_kind='LOT_BIN' AND s.stock_state='SELLABLE' AND s.available_qty>0
       AND p.deleted_at IS NULL AND p.is_active
       AND w.deleted_at IS NULL AND w.status='ACTIVE' AND w.ownership_scope='PLATFORM'
       -- Physical eligibility of orca_stock_storage_eligible without its request-scoped authorization.
       AND b.is_active AND z.is_active AND z.zone_type='STORAGE'
       AND NOT EXISTS(SELECT 1 FROM public.warehouse_blackouts d WHERE d.warehouse_id=w.id AND d.start_at<=p_now AND d.end_at>p_now)
       AND l.status IN ('SELLABLE','NEAR_EXPIRY')
       AND (NOT p.track_expiry OR l.expires_on>=(p_now AT TIME ZONE w.time_zone)::date+p.min_outbound_days)),0)::integer AS qty
   FROM public.products p JOIN subscribed t ON t.tenant_id=p.tenant_id
  )
  SELECT a.tenant_id,a.product_id,a.sku,a.qty,pub.version
  FROM current_available a
  LEFT JOIN public.channel_stock_publications pub ON pub.tenant_id=a.tenant_id AND pub.product_id=a.product_id
  -- A SKU never published starts when it first has stock; afterwards every change is published.
  WHERE (pub.tenant_id IS NULL AND a.qty>0) OR (pub.tenant_id IS NOT NULL AND pub.available_qty<>a.qty)
  ORDER BY a.tenant_id,a.product_id
  LIMIT p_limit
 LOOP
  next_version:=coalesce(c.version,0)+1;
  event_id:=gen_random_uuid();
  INSERT INTO public.channel_stock_publications(tenant_id,product_id,available_qty,version,published_at,last_event_id)
   VALUES(c.tenant_id,c.product_id,c.qty,next_version,p_now,event_id)
   ON CONFLICT (tenant_id,product_id) DO UPDATE SET available_qty=EXCLUDED.available_qty,version=EXCLUDED.version,
    published_at=EXCLUDED.published_at,last_event_id=EXCLUDED.last_event_id
   WHERE channel_stock_publications.version=next_version-1;
  -- Another worker published this version first; its event already carries the value.
  IF NOT FOUND THEN CONTINUE; END IF;
  INSERT INTO public.outbox_events(id,tenant_id,warehouse_id,owner_scope,aggregate_type,aggregate_id,type,schema_version,payload,updated_at)
   VALUES(event_id,c.tenant_id,NULL,'TENANT','product',c.product_id,'stock.available_changed',1,
    jsonb_build_object('eventId',event_id,'eventType','stock.available_changed','schemaVersion',1,'occurredAt',stamp,
     'recordedAt',stamp,'ownerScope','TENANT','tenantId',c.tenant_id,'warehouseId',NULL,
     'payload',jsonb_build_object('productId',c.product_id,'sku',c.sku,'availableQty',c.qty,'version',next_version)),
    p_now);
  published:=published+1;
 END LOOP;
 RETURN published;
END $$;
REVOKE ALL ON FUNCTION orca_channel_stock_publish(timestamptz,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orca_channel_stock_publish(timestamptz,integer) TO orca_worker_app;

-- Fanout may now claim the new topic (same owner/tenant restrictions as the other seller topics).
DROP POLICY fanout_outbox_topic_guard ON outbox_events;
CREATE POLICY fanout_outbox_topic_guard ON outbox_events AS RESTRICTIVE TO orca_worker_app
USING(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received','stock.available_changed')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)))
WITH CHECK(current_setting('app.system_job',true) IS DISTINCT FROM 'fanout_webhook' OR (
 type IN ('shipment.status_changed','shipment.returned','lot.near_expiry','stock.low','inventory.low_stock','asn.received','stock.available_changed')
 AND owner_scope='TENANT' AND tenant_id IS NOT NULL
 AND (nullif(current_setting('app.current_tenant',true),'') IS NULL OR tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid)));

COMMIT;
