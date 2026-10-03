-- Transaction context is set by authenticated server code, never by request payload.
-- Existing PrismaService helpers do not yet set the complete ORCA contract.
BEGIN;

CREATE FUNCTION orca_has_platform_role(allowed text[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.platform_user_roles g JOIN public.roles r ON r.id=g.role_id
      JOIN public.platform_users u ON u.id=g.platform_user_id
    WHERE g.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
      AND g.revoked_at IS NULL AND r.deleted_at IS NULL AND u.deleted_at IS NULL AND u.status='ACTIVE'
      AND r.code=ANY(allowed)
  );
$$;
CREATE FUNCTION orca_has_seller_role(allowed text[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles g JOIN public.roles r ON r.id=g.role_id JOIN public.users u ON u.id=g.user_id
    WHERE u.id=nullif(current_setting('app.seller_user',true),'')::uuid
      AND u.tenant_id=nullif(current_setting('app.current_tenant',true),'')::uuid
      AND g.tenant_id=u.tenant_id AND u.status='ACTIVE' AND u.deleted_at IS NULL
      AND r.deleted_at IS NULL AND r.code=ANY(allowed)
  );
$$;
CREATE FUNCTION orca_warehouse_allowed(warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT warehouse IS NOT NULL AND (
    public.orca_has_platform_role(ARRAY['ORCA_ADMIN','ORCA_ACCOUNTANT'])
    OR EXISTS (SELECT 1 FROM public.platform_user_warehouses a
      WHERE a.platform_user_id=nullif(current_setting('app.platform_user',true),'')::uuid
        AND a.warehouse_id=warehouse AND a.revoked_at IS NULL));
$$;

CREATE FUNCTION orca_resource_allowed(resource text, seller uuid, warehouse uuid, operation text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE is_read boolean := operation='read'; seller_match boolean; action text;
  actor_scope text; related_read boolean; related_write boolean;
  p_admin boolean; p_ops boolean; p_manager boolean; p_staff boolean; p_accountant boolean;
  s_owner boolean; s_staff boolean; w_allowed boolean;
BEGIN
  action=current_setting('app.orca_action',true);
  actor_scope=current_setting('app.actor_scope',true);
  IF actor_scope='TENANT' THEN
    IF nullif(current_setting('app.seller_user',true),'') IS NULL OR nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSIF actor_scope='PLATFORM' THEN
    IF nullif(current_setting('app.platform_user',true),'') IS NULL OR nullif(current_setting('app.seller_user',true),'') IS NOT NULL THEN RETURN false; END IF;
  ELSE RETURN false;
  END IF;
  -- A physical transaction touches parent metadata and occupancy as well as stock.
  -- These explicit dependencies still go through each resource's role/warehouse check.
  related_read=is_read AND resource IN ('warehouse','bin_occupancy','inventory','lot','execution','execution_internal','count_internal','asn','returns','disposition')
    AND split_part(action,'.',1) IN ('inventory','lot','execution','execution_internal','count_internal','asn','returns','disposition','shipment');
  related_write=resource IN ('inventory','bin_occupancy') AND operation<>'read'
    AND split_part(action,'.',1) IN ('inventory','execution','execution_internal','returns','disposition')
    AND split_part(action,'.',2) IN ('create','update','delete');
  related_write=related_write OR (resource='warehouse' AND operation='update'
    AND split_part(action,'.',1) IN ('inventory','execution','execution_internal','returns','disposition')
    AND split_part(action,'.',2) IN ('create','update','delete'));
  related_write=related_write OR (resource='execution' AND operation='update'
    AND split_part(action,'.',1)='shipment' AND split_part(action,'.',2) IN ('create','update'));
  related_write=related_write OR (resource IN ('finance','tariff','execution') AND operation='update'
    AND action=resource||'.create'); -- Parent locks during line/allocation creation.
  related_write=related_write OR (resource='outbox' AND operation='create'
    AND split_part(action,'.',1) IN ('inventory','lot','execution','execution_internal','asn','orders','shipment',
      'returns','disposition','claim','contract','finance','statement_review','payout_review','tariff','rule','exception')
    AND split_part(action,'.',2) IN ('create','update','delete'));
  IF NOT coalesce(action=resource||'.'||operation OR related_read OR related_write
    OR (is_read AND action=ANY(ARRAY[resource||'.create',resource||'.update',resource||'.delete'])),false) THEN RETURN false; END IF;
  seller_match=seller IS NOT NULL AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid;
  s_owner=public.orca_has_seller_role(ARRAY['SELLER_OWNER']);
  s_staff=public.orca_has_seller_role(ARRAY['SELLER_STAFF']);
  p_admin=public.orca_has_platform_role(ARRAY['ORCA_ADMIN']);
  p_ops=public.orca_has_platform_role(ARRAY['OPS_DISPATCHER']);
  p_manager=public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']);
  p_staff=public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']);
  p_accountant=public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']);
  w_allowed=public.orca_warehouse_allowed(warehouse);
  CASE resource
    WHEN 'warehouse' THEN RETURN (is_read AND ((s_owner OR s_staff) OR (w_allowed AND (p_admin OR p_ops OR p_manager OR p_staff))))
      OR (NOT is_read AND (p_admin OR (related_write AND w_allowed AND (p_manager OR p_staff))));
    WHEN 'bin_occupancy' THEN RETURN w_allowed AND (p_admin AND is_read OR p_ops AND is_read OR p_manager OR p_staff);
    WHEN 'inventory' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR (w_allowed AND ((is_read AND (p_admin OR p_ops OR p_accountant)) OR p_manager OR p_staff));
    WHEN 'lot' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR
      (public.orca_warehouse_allowed(nullif(current_setting('app.warehouse',true),'')::uuid)
        AND ((is_read AND (p_admin OR p_ops OR p_manager OR p_staff)) OR p_ops OR p_manager OR (operation='create' AND p_staff)));
    WHEN 'asn' THEN RETURN (seller_match AND (s_owner OR s_staff)) OR (is_read AND w_allowed AND (p_admin OR p_ops OR p_manager OR p_staff));
    WHEN 'execution' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR (related_write AND p_ops) OR p_manager OR p_staff));
    WHEN 'execution_internal' THEN RETURN w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff);
    WHEN 'count_internal' THEN RETURN w_allowed AND (p_manager OR p_staff OR (is_read AND p_admin));
    WHEN 'returns' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff));
    WHEN 'disposition' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR (w_allowed AND ((is_read AND (p_admin OR p_ops)) OR p_manager OR p_staff));
    WHEN 'claim' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR p_accountant OR (w_allowed AND p_ops) OR (is_read AND p_admin);
    WHEN 'contract' THEN RETURN (seller_match AND s_owner AND (is_read OR operation IN ('create','update'))) OR p_admin OR p_accountant OR (is_read AND p_ops);
    WHEN 'finance' THEN RETURN (is_read AND seller_match AND s_owner) OR p_accountant OR (is_read AND p_admin);
    WHEN 'payout_review' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='create')) OR p_accountant OR (is_read AND p_admin);
    WHEN 'statement_review' THEN RETURN (seller_match AND s_owner AND (is_read OR operation='update')) OR p_accountant OR (is_read AND p_admin);
    WHEN 'tariff' THEN RETURN p_admin OR p_accountant OR (is_read AND s_owner);
    WHEN 'carrier' THEN RETURN p_admin OR (is_read AND p_accountant);
    WHEN 'carrier_purchase' THEN RETURN p_admin OR p_accountant;
    WHEN 'rule' THEN RETURN p_admin OR (p_ops AND (warehouse IS NULL OR w_allowed));
    WHEN 'orders' THEN RETURN (seller_match AND s_owner) OR (is_read AND seller_match AND s_staff) OR (is_read AND (p_admin OR p_accountant)) OR
      (warehouse IS NOT NULL AND w_allowed AND ((is_read AND (p_admin OR p_accountant OR p_staff)) OR p_ops OR p_manager));
    WHEN 'shipment' THEN RETURN (is_read AND seller_match AND (s_owner OR s_staff)) OR
      (w_allowed AND (p_ops OR (is_read AND (p_admin OR p_manager OR p_staff OR p_accountant))));
    WHEN 'reconciliation' THEN RETURN p_accountant OR (is_read AND p_admin);
    WHEN 'outbox' THEN
      IF related_write THEN RETURN public.orca_resource_allowed(split_part(action,'.',1),seller,warehouse,split_part(action,'.',2)); END IF;
      RETURN is_read AND p_admin;
    WHEN 'exception' THEN RETURN w_allowed AND (p_ops OR p_manager OR (is_read AND p_admin));
    WHEN 'ai' THEN RETURN (seller_match AND s_owner) OR p_admin OR p_accountant OR (w_allowed AND (p_ops OR p_manager));
    ELSE RETURN false;
  END CASE;
END $$;

-- Both permissive and restrictive policies: rerunning legacy bootstrap cannot OR
-- its tenant/platform policy around the new resource/role/warehouse checks.
-- The scope is row-level; API action authorization and field projection remain mandatory.
DO $$
DECLARE entry jsonb; t text; resource text; seller_column text; warehouse_column text;
  seller_expression text; warehouse_expression text; op text; command text; expression text; old_policy record;
  entries jsonb := '[
  {
    "table": "warehouses",
    "resource": "warehouse",
    "seller": "tenant_id",
    "warehouse": "id"
  },
  {
    "table": "warehouse_blackouts",
    "resource": "warehouse",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "inventory_stocks",
    "resource": "inventory",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "inventory_reservations",
    "resource": "inventory",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "inventory_transactions",
    "resource": "inventory",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "routing_rules",
    "resource": "rule",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "routing_rule_versions",
    "resource": "rule",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "rule_simulation_logs",
    "resource": "rule",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "fallback_chains",
    "resource": "rule",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "orders",
    "resource": "orders",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "order_items",
    "resource": "orders",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "fulfillment_orders",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "fulfillment_order_items",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "carrier_rate_cards",
    "resource": "carrier_purchase",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "dispatch_decisions",
    "resource": "shipment",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "dispatch_attempts",
    "resource": "shipment",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "shipments",
    "resource": "shipment",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "reconciliation_batches",
    "resource": "reconciliation",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "reconciliation_records",
    "resource": "reconciliation",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "reconciliation_match_overrides",
    "resource": "reconciliation",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "dispute_tickets",
    "resource": "reconciliation",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "dispute_ticket_items",
    "resource": "reconciliation",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "outbox_events",
    "resource": "outbox",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "seller_contracts",
    "resource": "contract",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "service_plan_versions",
    "resource": "tariff",
    "seller": null,
    "warehouse": null
  },
  {
    "table": "service_tariff_versions",
    "resource": "tariff",
    "seller": null,
    "warehouse": null
  },
  {
    "table": "service_tariff_lines",
    "resource": "tariff",
    "seller": null,
    "warehouse": null
  },
  {
    "table": "seller_freight_tariff_versions",
    "resource": "tariff",
    "seller": null,
    "warehouse": null
  },
  {
    "table": "seller_freight_tariff_lines",
    "resource": "tariff",
    "seller": null,
    "warehouse": null
  },
  {
    "table": "warehouse_zones",
    "resource": "warehouse",
    "seller": null,
    "warehouse": "warehouse_id"
  },
  {
    "table": "bin_locations",
    "resource": "warehouse",
    "seller": null,
    "warehouse": "warehouse_id"
  },
  {
    "table": "bin_occupancies",
    "resource": "bin_occupancy",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "product_lots",
    "resource": "lot",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "inbound_shipments",
    "resource": "asn",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "inbound_lines",
    "resource": "asn",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "receiving_records",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "qc_results",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "putaway_tasks",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "fulfillment_item_lots",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "pick_waves",
    "resource": "execution_internal",
    "seller": null,
    "warehouse": "warehouse_id"
  },
  {
    "table": "pick_confirmations",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "packing_records",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "packing_material_usages",
    "resource": "execution",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "manifests",
    "resource": "execution_internal",
    "seller": null,
    "warehouse": "warehouse_id"
  },
  {
    "table": "manifest_shipments",
    "resource": "execution_internal",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "carrier_accounts",
    "resource": "carrier",
    "seller": null,
    "warehouse": "warehouse_id"
  },
  {
    "table": "return_orders",
    "resource": "returns",
    "seller": "tenant_id",
    "warehouse": "origin_warehouse_id"
  },
  {
    "table": "return_lines",
    "resource": "returns",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "stock_disposition_requests",
    "resource": "disposition",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "cycle_counts",
    "resource": "execution_internal",
    "seller": null,
    "warehouse": "warehouse_id"
  },
  {
    "table": "cycle_count_lines",
    "resource": "count_internal",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "claims",
    "resource": "claim",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "billable_events",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "invoices",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "invoice_lines",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "seller_ledger_entries",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "payment_obligations",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "payment_transactions",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "payment_allocations",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "payment_notifications",
    "resource": "reconciliation",
    "seller": null,
    "warehouse": null
  },
  {
    "table": "payout_statements",
    "resource": "statement_review",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "payout_lines",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "payout_disputes",
    "resource": "payout_review",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "payout_transfers",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "inventory_daily_snapshots",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "reconciliation_postings",
    "resource": "finance",
    "seller": "tenant_id",
    "warehouse": null
  },
  {
    "table": "operational_exceptions",
    "resource": "exception",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "ai_suggestions",
    "resource": "ai",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  },
  {
    "table": "forecasts",
    "resource": "ai",
    "seller": "tenant_id",
    "warehouse": "warehouse_id"
  }
]'::jsonb;
BEGIN
  -- Filled by the repository generation step from the actual schema inventory.
  -- ORCA_POLICY_ENTRIES
  FOR entry IN SELECT * FROM jsonb_array_elements(entries) LOOP
    t=entry->>'table';resource=entry->>'resource';seller_column=entry->>'seller';warehouse_column=entry->>'warehouse';
    seller_expression=CASE WHEN seller_column IS NULL THEN 'NULL::uuid' ELSE format('%I',seller_column) END;
    warehouse_expression=CASE WHEN warehouse_column IS NULL THEN 'NULL::uuid' ELSE format('%I',warehouse_column) END;
    FOR old_policy IN SELECT polname FROM pg_policy WHERE polrelid=format('public.%I',t)::regclass LOOP
      EXECUTE format('DROP POLICY %I ON public.%I',old_policy.polname,t);
    END LOOP;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    FOREACH op IN ARRAY ARRAY['read','create','update','delete'] LOOP
      command=CASE op WHEN 'read' THEN 'SELECT' WHEN 'create' THEN 'INSERT' WHEN 'update' THEN 'UPDATE' ELSE 'DELETE' END;
      expression=format('public.orca_resource_allowed(%L,%s,%s,%L)',resource,seller_expression,warehouse_expression,op);
      IF op='create' THEN
        EXECUTE format('CREATE POLICY orca_%s ON public.%I FOR %s WITH CHECK (%s)',op,t,command,expression);
        EXECUTE format('CREATE POLICY orca_%s_guard ON public.%I AS RESTRICTIVE FOR %s WITH CHECK (%s)',op,t,command,expression);
      ELSIF op='update' THEN
        EXECUTE format('CREATE POLICY orca_%s ON public.%I FOR %s USING (%s) WITH CHECK (%s)',op,t,command,expression,expression);
        EXECUTE format('CREATE POLICY orca_%s_guard ON public.%I AS RESTRICTIVE FOR %s USING (%s) WITH CHECK (%s)',op,t,command,expression,expression);
      ELSE
        EXECUTE format('CREATE POLICY orca_%s ON public.%I FOR %s USING (%s)',op,t,command,expression);
        EXECUTE format('CREATE POLICY orca_%s_guard ON public.%I AS RESTRICTIVE FOR %s USING (%s)',op,t,command,expression);
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- SELECT FOR UPDATE needs an UPDATE policy to acquire the bin parent lock.
-- Actual metadata UPDATE/DELETE remains Admin-only; row locking fires no trigger.
CREATE FUNCTION orca_warehouse_metadata_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.actor_scope',true) IN ('TENANT','PLATFORM')
    AND NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) THEN
    RAISE EXCEPTION 'Warehouse metadata mutation requires Admin' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER orca_warehouse_metadata_write_guard BEFORE UPDATE OR DELETE ON warehouses FOR EACH ROW EXECUTE FUNCTION orca_warehouse_metadata_write_guard();
CREATE TRIGGER orca_zone_metadata_write_guard BEFORE UPDATE OR DELETE ON warehouse_zones FOR EACH ROW EXECUTE FUNCTION orca_warehouse_metadata_write_guard();
CREATE TRIGGER orca_bin_metadata_write_guard BEFORE UPDATE OR DELETE ON bin_locations FOR EACH ROW EXECUTE FUNCTION orca_warehouse_metadata_write_guard();

-- Booking locks execution/packing rows without granting Ops physical mutations.
CREATE FUNCTION orca_booking_dependency_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.actor_scope',true)='PLATFORM'
    AND public.orca_has_platform_role(ARRAY['OPS_DISPATCHER'])
    AND NOT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER','WAREHOUSE_STAFF']) THEN
    IF TG_TABLE_NAME='fulfillment_orders' THEN
      IF (to_jsonb(NEW)-ARRAY['status','version','updated_at'])=(to_jsonb(OLD)-ARRAY['status','version','updated_at'])
        AND OLD.status IN ('PACKED','LABEL_VERIFYING','LABEL_CREATED','DISPATCH_FAILED')
        AND NEW.status IN ('LABEL_VERIFYING','LABEL_CREATED','DISPATCH_FAILED')
        AND NEW.version=OLD.version+1 THEN RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION 'Booking cannot mutate physical fulfillment evidence' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['fulfillment_orders','fulfillment_order_items','receiving_records','qc_results',
    'putaway_tasks','fulfillment_item_lots','pick_confirmations','packing_records','packing_material_usages'] LOOP
    EXECUTE format('CREATE TRIGGER orca_booking_dependency_write_guard BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION orca_booking_dependency_write_guard()',t);
  END LOOP;
END $$;

COMMIT;
