-- SS-990: additive signing evidence and commercial versioning; no existing data is rewritten.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "seller_contracts" ADD COLUMN     "agreement_id" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "commercial_agreements" (
    "id" UUID NOT NULL,
    "version_ref" TEXT NOT NULL,
    "plan_version_id" UUID NOT NULL,
    "service_tariff_version_id" UUID NOT NULL,
    "freight_tariff_version_id" UUID NOT NULL,
    "template_id" TEXT NOT NULL,
    "signer_role" TEXT NOT NULL,
    "provider_owner_email" TEXT NOT NULL,
    "composition_mode" TEXT NOT NULL DEFAULT 'EXISTING_FIELDS',
    "template_hash" TEXT NOT NULL,
    "original_pdf_key" TEXT NOT NULL,
    "deposit_required_vnd" DECIMAL(20,0) NOT NULL,
    "credit_limit_vnd" DECIMAL(20,0) NOT NULL,
    "claim_cap_vnd" DECIMAL(20,0) NOT NULL,
    "published_at" TIMESTAMPTZ(6) NOT NULL,
    "retired_at" TIMESTAMPTZ(6),
    "published_by_platform_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commercial_agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_signing_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "operation_key" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "snapshot_hash" TEXT NOT NULL,
    "signer_email" TEXT NOT NULL,
    "signer_role" TEXT NOT NULL,
    "provider_environment" TEXT NOT NULL,
    "template_id" TEXT NOT NULL,
    "document_id" TEXT,
    "invite_id" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'COPY',
    "status" TEXT NOT NULL DEFAULT 'PREPARING',
    "attempt_started_at" TIMESTAMPTZ(6),
    "lease_until" TIMESTAMPTZ(6),
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error_code" TEXT,
    "original_pdf_key" TEXT,
    "original_pdf_hash" TEXT,
    "signed_pdf_key" TEXT,
    "signed_pdf_hash" TEXT,
    "history_key" TEXT,
    "history_hash" TEXT,
    "acceptance_ip" TEXT,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contract_signing_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_acceptances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "signing_request_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "agreement_version_ref" TEXT NOT NULL,
    "snapshot_hash" TEXT NOT NULL,
    "signed_pdf_hash" TEXT NOT NULL,
    "history_hash" TEXT NOT NULL,
    "ip" TEXT,
    "accepted_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contract_acceptances_pkey" PRIMARY KEY ("id")
);

CREATE TABLE signnow_event_receipts (
 id uuid PRIMARY KEY,provider_environment text NOT NULL,external_event_ref text NOT NULL,
 document_id text NOT NULL,event_type text NOT NULL,payload_hash text NOT NULL,
 status text NOT NULL DEFAULT 'RECEIVED',attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(),last_error text,received_at timestamptz NOT NULL DEFAULT now(),processed_at timestamptz,
 CONSTRAINT signnow_receipt_state_check CHECK(status IN ('RECEIVED','PROCESSED','FAILED') AND attempts>=0),
 CONSTRAINT signnow_receipt_document_check CHECK(document_id~'^[a-fA-F0-9]{40}$' AND payload_hash~'^[a-f0-9]{64}$'),
 CONSTRAINT signnow_receipt_environment_check CHECK(provider_environment IN ('https://api.signnow.com','https://api-eval.signnow.com'))
);
CREATE UNIQUE INDEX signnow_event_unique ON signnow_event_receipts(provider_environment,external_event_ref);
CREATE INDEX signnow_event_receipts_status_available_at_idx ON signnow_event_receipts(status,available_at);

ALTER TABLE signnow_event_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE signnow_event_receipts FORCE ROW LEVEL SECURITY;
CREATE FUNCTION orca_signnow_callback_admission(environment text,event_ref text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT current_user IN ('app_user','smartchain_app') AND current_setting('app.actor_scope',true)='SIGNNOW_WEBHOOK'
  AND current_setting('app.orca_action',true)='signnow_event.create'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND nullif(current_setting('app.current_tenant',true),'') IS NULL
  AND environment=current_setting('app.signnow_environment',true) AND event_ref=current_setting('app.signnow_event_ref',true);
$$;
CREATE FUNCTION orca_signnow_receipt_worker(id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT current_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
  AND current_setting('app.system_job',true)='commercial_signnow_receipts'
  AND current_setting('app.orca_action',true) IN ('signnow_event.update','outbox.create')
  AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND nullif(current_setting('app.current_tenant',true),'') IS NULL
  AND (id::text=current_setting('app.job_id',true) OR (nullif(current_setting('app.job_id',true),'') IS NULL AND current_setting('app.orca_action',true)='signnow_event.update'));
$$;
CREATE POLICY signnow_callback_read ON signnow_event_receipts FOR SELECT USING(orca_signnow_callback_admission(provider_environment,external_event_ref) OR orca_signnow_receipt_worker(id));
CREATE POLICY signnow_callback_insert ON signnow_event_receipts FOR INSERT WITH CHECK(orca_signnow_callback_admission(provider_environment,external_event_ref) AND status='RECEIVED' AND attempts=0 AND processed_at IS NULL AND last_error IS NULL);
CREATE POLICY signnow_receipt_update ON signnow_event_receipts FOR UPDATE USING(orca_signnow_receipt_worker(id)) WITH CHECK(orca_signnow_receipt_worker(id));
CREATE POLICY signnow_read_guard ON signnow_event_receipts AS RESTRICTIVE FOR SELECT USING(orca_signnow_callback_admission(provider_environment,external_event_ref) OR orca_signnow_receipt_worker(id));
CREATE POLICY signnow_insert_guard ON signnow_event_receipts AS RESTRICTIVE FOR INSERT WITH CHECK(orca_signnow_callback_admission(provider_environment,external_event_ref) AND status='RECEIVED' AND attempts=0 AND processed_at IS NULL AND last_error IS NULL);
CREATE POLICY signnow_update_guard ON signnow_event_receipts AS RESTRICTIVE FOR UPDATE USING(orca_signnow_receipt_worker(id)) WITH CHECK(orca_signnow_receipt_worker(id));
CREATE FUNCTION orca_signnow_receipt_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (to_jsonb(NEW)-ARRAY['status','attempts','available_at','last_error','processed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','attempts','available_at','last_error','processed_at']) THEN
  RAISE EXCEPTION 'Callback identity and masked evidence are immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_signnow_receipt_immutable BEFORE UPDATE ON signnow_event_receipts FOR EACH ROW EXECUTE FUNCTION orca_signnow_receipt_immutable();
GRANT SELECT ON signnow_event_receipts TO orca_worker_app;
GRANT UPDATE(status,attempts,available_at,last_error,processed_at) ON signnow_event_receipts TO orca_worker_app;

-- CreateTable
CREATE TABLE "seller_plan_changes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "plan_version_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "effective_on" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "operation_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_plan_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commercial_agreements_version_ref_key" ON "commercial_agreements"("version_ref");

-- CreateIndex
CREATE INDEX "commercial_agreements_plan_version_id_retired_at_idx" ON "commercial_agreements"("plan_version_id", "retired_at");

-- CreateIndex
CREATE UNIQUE INDEX "contract_signing_requests_document_id_key" ON "contract_signing_requests"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_signing_requests_invite_id_key" ON "contract_signing_requests"("invite_id");

-- CreateIndex
CREATE INDEX "contract_signing_requests_status_next_attempt_at_idx" ON "contract_signing_requests"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "contract_signing_requests_tenant_id_id_key" ON "contract_signing_requests"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_signing_requests_tenant_id_operation_key_key" ON "contract_signing_requests"("tenant_id", "operation_key");

-- CreateIndex
CREATE UNIQUE INDEX "contract_signing_requests_tenant_id_contract_id_key" ON "contract_signing_requests"("tenant_id", "contract_id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_acceptances_signing_request_id_key" ON "contract_acceptances"("signing_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_acceptances_tenant_id_contract_id_key" ON "contract_acceptances"("tenant_id", "contract_id");

-- CreateIndex
CREATE INDEX "seller_plan_changes_tenant_id_status_effective_on_idx" ON "seller_plan_changes"("tenant_id", "status", "effective_on");

-- CreateIndex
CREATE UNIQUE INDEX "seller_plan_changes_tenant_id_operation_key_key" ON "seller_plan_changes"("tenant_id", "operation_key");

-- AddForeignKey
ALTER TABLE "commercial_agreements" ADD CONSTRAINT "commercial_agreements_plan_version_id_fkey" FOREIGN KEY ("plan_version_id") REFERENCES "service_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commercial_agreements" ADD CONSTRAINT "commercial_agreements_service_tariff_version_id_fkey" FOREIGN KEY ("service_tariff_version_id") REFERENCES "service_tariff_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commercial_agreements" ADD CONSTRAINT "commercial_agreements_freight_tariff_version_id_fkey" FOREIGN KEY ("freight_tariff_version_id") REFERENCES "seller_freight_tariff_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_signing_requests" ADD CONSTRAINT "contract_signing_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_signing_requests" ADD CONSTRAINT "contract_signing_requests_tenant_id_contract_id_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "seller_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_acceptances" ADD CONSTRAINT "contract_acceptances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_acceptances" ADD CONSTRAINT "contract_acceptances_tenant_id_contract_id_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "seller_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_acceptances" ADD CONSTRAINT "contract_acceptances_signing_request_id_fkey" FOREIGN KEY ("signing_request_id") REFERENCES "contract_signing_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_plan_changes" ADD CONSTRAINT "seller_plan_changes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_plan_changes" ADD CONSTRAINT "seller_plan_changes_tenant_id_contract_id_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "seller_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_plan_changes" ADD CONSTRAINT "seller_plan_changes_plan_version_id_fkey" FOREIGN KEY ("plan_version_id") REFERENCES "service_plan_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_contracts" ADD CONSTRAINT "seller_contracts_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "commercial_agreements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE commercial_agreements ADD CONSTRAINT commercial_agreement_amount_check CHECK
 (deposit_required_vnd >= 0 AND credit_limit_vnd >= 0 AND claim_cap_vnd >= 0);
ALTER TABLE contract_signing_requests ADD CONSTRAINT commercial_signing_state_check CHECK
 (status IN ('PREPARING','IN_PROGRESS','COMPLETED','DECLINED','EXPIRED','CANCELLED','UNKNOWN','FAILED'));
ALTER TABLE contract_signing_requests ADD CONSTRAINT commercial_signing_complete_check CHECK
 (status <> 'COMPLETED' OR (signed_pdf_key IS NOT NULL AND signed_pdf_hash IS NOT NULL
  AND history_key IS NOT NULL AND history_hash IS NOT NULL AND completed_at IS NOT NULL));
ALTER TABLE contract_signing_requests ADD CONSTRAINT commercial_signer_owner_fkey
 FOREIGN KEY(tenant_id,created_by_user_id) REFERENCES users(tenant_id,id) ON DELETE RESTRICT;
ALTER TABLE contract_acceptances ADD CONSTRAINT commercial_acceptance_owner_fkey
 FOREIGN KEY(tenant_id,user_id) REFERENCES users(tenant_id,id) ON DELETE RESTRICT;
ALTER TABLE contract_acceptances ADD CONSTRAINT commercial_acceptance_request_scope_fkey
 FOREIGN KEY(tenant_id,signing_request_id) REFERENCES contract_signing_requests(tenant_id,id) ON DELETE RESTRICT;
ALTER TABLE seller_plan_changes ADD CONSTRAINT commercial_change_owner_fkey
 FOREIGN KEY(tenant_id,requested_by_user_id) REFERENCES users(tenant_id,id) ON DELETE RESTRICT;
ALTER TABLE seller_plan_changes ADD CONSTRAINT commercial_change_state_check CHECK
 (status IN ('REQUESTED','SCHEDULED','APPLIED','REJECTED','CANCELLED'));

-- Preserve the currently deployed human/worker policy verbatim, then add only two scoped SS-990 jobs.
DO $$ DECLARE definition text; BEGIN
 definition := pg_get_functiondef('public.orca_resource_allowed(text,uuid,uuid,text)'::regprocedure);
 definition := replace(definition, 'CREATE OR REPLACE FUNCTION public.orca_resource_allowed(',
   'CREATE FUNCTION public.orca_resource_allowed_before_ss990(');
 EXECUTE definition;
END $$;

CREATE FUNCTION orca_commercial_worker_scope(seller uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
 SELECT current_user='orca_worker_app'
  AND current_setting('app.actor_scope',true)='SYSTEM'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL
  AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND current_setting('app.system_job',true) IN ('commercial_signing','commercial_invoice','commercial_plan_change')
  AND nullif(current_setting('app.job_id',true),'') IS NOT NULL
  AND nullif(current_setting('app.current_tenant',true),'') IS NOT NULL
  AND (seller IS NULL OR seller=nullif(current_setting('app.current_tenant',true),'')::uuid);
$$;

CREATE OR REPLACE FUNCTION orca_resource_allowed(resource text, seller uuid, warehouse uuid, operation text)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE job text := current_setting('app.system_job',true); action text := current_setting('app.orca_action',true);
BEGIN
 IF current_setting('app.actor_scope',true)='PLATFORM' AND nullif(current_setting('app.seller_user',true),'') IS NOT NULL THEN RETURN false; END IF;
 IF current_setting('app.actor_scope',true)='TENANT' AND nullif(current_setting('app.platform_user',true),'') IS NOT NULL THEN RETURN false; END IF;
 IF operation='read' AND action='contract.update' AND resource IN ('inventory','orders','asn','returns','claim','finance','payout_review','statement_review','execution')
   AND current_setting('app.actor_scope',true)='PLATFORM'
   AND seller=nullif(current_setting('app.current_tenant',true),'')::uuid
   AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) THEN
   -- UC-13 closeout readiness reads only; no stock or financial mutation is granted.
   RETURN true;
 END IF;
 IF operation='read' AND resource IN ('contract','tariff') AND action='finance.read'
   AND current_setting('app.actor_scope',true)='PLATFORM'
   AND (seller IS NULL OR seller=nullif(current_setting('app.current_tenant',true),'')::uuid)
   AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN','ORCA_ACCOUNTANT']) THEN
   -- Current contract/plan are dependencies of the verified activation and finance read models.
   RETURN true;
 END IF;
 IF resource IN ('inventory','orders') AND operation='read' AND action='contract.read'
  AND nullif(current_setting('app.current_tenant',true),'')::uuid=seller
  AND (public.orca_has_seller_role(ARRAY['SELLER_OWNER']) OR public.orca_has_platform_role(ARRAY['ORCA_ADMIN','ORCA_ACCOUNTANT'])) THEN
  -- SS-990 aggregate quota read model; HTTP DTOs expose counts/volume, not stock or order fields.
  RETURN true;
 END IF;
 IF current_setting('app.actor_scope',true)='SYSTEM' AND job IN ('commercial_signing','commercial_invoice','commercial_plan_change') THEN
  IF NOT public.orca_commercial_worker_scope(seller) THEN RETURN false; END IF;
  IF job='commercial_signing' AND action='contract.update' THEN
   RETURN (resource='contract' AND operation IN ('read','create','update'))
     OR (resource='tariff' AND operation='read');
  END IF;
  IF job='commercial_invoice' AND action='finance.create' THEN
   RETURN (resource='finance' AND operation IN ('read','create','update'))
     OR (resource IN ('contract','tariff') AND operation='read');
  END IF;
  IF job='commercial_plan_change' AND action='contract.update' THEN
   RETURN (resource='contract' AND operation IN ('read','update')) OR (resource IN ('inventory','tariff') AND operation='read');
  END IF;
  RETURN false;
 END IF;
 IF resource IN ('tariff','contract') AND operation IN ('read','update')
   AND current_setting('app.actor_scope',true)='PLATFORM'
   AND action IN ('finance.create','finance.update') AND public.orca_has_platform_role(ARRAY['ORCA_ACCOUNTANT']) THEN
  -- Activation locks the current contract; the metadata trigger still prohibits Accountant mutations.
  RETURN operation='read' OR resource='contract';
 END IF;
 IF resource='tariff' AND operation='read' AND current_setting('app.actor_scope',true) IN ('TENANT','PLATFORM')
   AND action IN ('contract.create','contract.update') THEN
  RETURN public.orca_has_seller_role(ARRAY['SELLER_OWNER']) OR public.orca_has_platform_role(ARRAY['ORCA_ADMIN']);
 END IF;
 RETURN public.orca_resource_allowed_before_ss990(resource,seller,warehouse,operation);
END $$;

-- Durable work discovery uses only whitelisted outbox events; signing records have no global scan policy.
DO $$ DECLARE t text; resource text; seller text; expression text; op text; command text; BEGIN
 FOREACH t IN ARRAY ARRAY['commercial_agreements','contract_signing_requests','contract_acceptances','seller_plan_changes'] LOOP
  resource := CASE WHEN t='commercial_agreements' THEN 'tariff' ELSE 'contract' END;
  seller := CASE WHEN t='commercial_agreements' THEN 'NULL::uuid' ELSE 'tenant_id' END;
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
  FOREACH op IN ARRAY ARRAY['read','create','update','delete'] LOOP
   command := CASE op WHEN 'read' THEN 'SELECT' WHEN 'create' THEN 'INSERT' WHEN 'update' THEN 'UPDATE' ELSE 'DELETE' END;
   expression := format('public.orca_resource_allowed(%L,%s,NULL::uuid,%L)',resource,seller,op);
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

CREATE FUNCTION orca_signnow_receipt_lookup(document text,environment text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT current_user='orca_worker_app' AND current_setting('app.actor_scope',true)='SYSTEM'
  AND current_setting('app.system_job',true)='commercial_signnow_receipts' AND current_setting('app.orca_action',true)='outbox.create'
  AND nullif(current_setting('app.seller_user',true),'') IS NULL AND nullif(current_setting('app.platform_user',true),'') IS NULL
  AND EXISTS(SELECT 1 FROM signnow_event_receipts r WHERE r.id::text=current_setting('app.job_id',true) AND r.document_id=document AND r.provider_environment=environment AND r.status='RECEIVED');
$$;
CREATE POLICY commercial_receipt_mapping ON contract_signing_requests FOR SELECT USING(orca_signnow_receipt_lookup(document_id,provider_environment));
ALTER POLICY orca_read_guard ON contract_signing_requests USING(orca_resource_allowed('contract',tenant_id,NULL::uuid,'read') OR orca_signnow_receipt_lookup(document_id,provider_environment));

CREATE POLICY commercial_signing_job_guard ON contract_signing_requests AS RESTRICTIVE FOR ALL
 USING (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true))
 WITH CHECK (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true));
CREATE POLICY commercial_contract_job_guard ON seller_contracts AS RESTRICTIVE FOR ALL
 USING (NOT public.orca_commercial_worker_scope(tenant_id) OR id::text=current_setting('app.job_id',true))
 WITH CHECK (NOT public.orca_commercial_worker_scope(tenant_id) OR id::text=current_setting('app.job_id',true));
CREATE POLICY commercial_invoice_job_guard ON invoices AS RESTRICTIVE FOR ALL
 USING (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true))
 WITH CHECK (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true));
CREATE POLICY commercial_obligation_job_guard ON payment_obligations AS RESTRICTIVE FOR ALL
 USING (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true))
 WITH CHECK (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true));

-- Restrictive row policies complement exact grants. Worker never writes receipts, allocations or identities.
GRANT SELECT ON commercial_agreements, contract_signing_requests, contract_acceptances,
 seller_contracts, service_plan_versions, subscription_plans, service_tariff_versions, seller_freight_tariff_versions,
 invoices, invoice_lines, payment_obligations, seller_ledger_entries TO orca_worker_app;
GRANT SELECT (tenant_id,user_id,role_id) ON user_roles TO orca_worker_app;
GRANT SELECT (id,code,deleted_at) ON roles TO orca_worker_app;
GRANT UPDATE (stage,status,attempt_started_at,lease_until,next_attempt_at,error_code,document_id,invite_id,
 original_pdf_key,original_pdf_hash,signed_pdf_key,signed_pdf_hash,history_key,history_hash,completed_at,updated_at)
 ON contract_signing_requests TO orca_worker_app;
GRANT UPDATE (status,accepted_by_user_id,accepted_at,signed_evidence_key,version,updated_at)
 ON seller_contracts TO orca_worker_app;
GRANT INSERT ON contract_acceptances, invoices, invoice_lines, payment_obligations, seller_ledger_entries TO orca_worker_app;
GRANT UPDATE (status,issued_at,updated_at) ON invoices TO orca_worker_app;
-- PostgreSQL row locks require one UPDATE privilege. Actual tenant metadata writes stay prohibited for these jobs.
GRANT UPDATE (updated_at) ON tenants TO orca_worker_app;
CREATE FUNCTION orca_commercial_worker_tenant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_user='orca_worker_app' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
  RAISE EXCEPTION 'Background signing and invoice jobs cannot mutate seller identity or service state' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_commercial_worker_tenant_guard BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION orca_commercial_worker_tenant_guard();

-- Serialize a downgrade occupancy snapshot with physical stock changes, including new rows (not just existing row locks).
CREATE FUNCTION orca_commercial_stock_seller_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.on_hand_qty IS NOT DISTINCT FROM OLD.on_hand_qty AND NEW.warehouse_id IS NOT DISTINCT FROM OLD.warehouse_id THEN RETURN NEW; END IF;
 PERFORM id FROM tenants WHERE id=NEW.tenant_id FOR UPDATE;
 RETURN NEW;
END $$;
CREATE TRIGGER commercial_stock_seller_lock BEFORE INSERT OR UPDATE ON inventory_stocks FOR EACH ROW EXECUTE FUNCTION orca_commercial_stock_seller_lock();
GRANT SELECT ON seller_plan_changes TO orca_worker_app;
GRANT UPDATE (status) ON seller_plan_changes TO orca_worker_app;
CREATE POLICY commercial_plan_change_job_guard ON seller_plan_changes AS RESTRICTIVE FOR ALL
 USING (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true))
 WITH CHECK (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true));

CREATE FUNCTION orca_commercial_plan_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'REQUESTED' OR NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
   OR NEW.requested_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid THEN
   RAISE EXCEPTION 'Only the current Owner may request a plan change' USING ERRCODE='42501';
  END IF;
 ELSE
  IF (to_jsonb(NEW)-'status') IS DISTINCT FROM (to_jsonb(OLD)-'status') THEN
   RAISE EXCEPTION 'Plan-change terms and references are immutable' USING ERRCODE='23514';
  END IF;
  IF public.orca_commercial_worker_scope(OLD.tenant_id) AND current_setting('app.system_job',true)='commercial_plan_change' THEN
   IF OLD.status<>'SCHEDULED' OR NEW.status NOT IN ('APPLIED','REJECTED') THEN RAISE EXCEPTION 'Invalid scheduled change transition' USING ERRCODE='23514'; END IF;
  ELSIF public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) THEN
   IF OLD.status<>'REQUESTED' OR NEW.status NOT IN ('SCHEDULED','REJECTED') THEN RAISE EXCEPTION 'Invalid admin schedule transition' USING ERRCODE='23514'; END IF;
  ELSE RAISE EXCEPTION 'Only Admin schedules and the scoped worker applies plan changes' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_commercial_plan_change_guard BEFORE INSERT OR UPDATE ON seller_plan_changes FOR EACH ROW EXECUTE FUNCTION orca_commercial_plan_change_guard();
CREATE UNIQUE INDEX commercial_one_pending_plan_change ON seller_plan_changes(tenant_id,contract_id) WHERE status IN ('REQUESTED','SCHEDULED');

CREATE TRIGGER commercial_acceptance_immutable BEFORE UPDATE OR DELETE ON contract_acceptances
 FOR EACH ROW EXECUTE FUNCTION orca_append_only();

CREATE FUNCTION orca_commercial_signing_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'PREPARING' OR NEW.stage<>'COPY' OR NEW.document_id IS NOT NULL OR NEW.invite_id IS NOT NULL
    OR NEW.signed_pdf_key IS NOT NULL OR NEW.signed_pdf_hash IS NOT NULL OR NEW.history_key IS NOT NULL
    OR NEW.history_hash IS NOT NULL OR NEW.completed_at IS NOT NULL
    OR NOT public.orca_has_seller_role(ARRAY['SELLER_OWNER'])
    OR NEW.created_by_user_id IS DISTINCT FROM nullif(current_setting('app.seller_user',true),'')::uuid THEN
   RAISE EXCEPTION 'Only the current Owner may create an unprocessed signing intent' USING ERRCODE='42501';
  END IF;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF NOT public.orca_commercial_worker_scope(OLD.tenant_id) OR current_setting('app.system_job',true)<>'commercial_signing' THEN
   RAISE EXCEPTION 'Signing evidence can only be updated by its scoped verification job' USING ERRCODE='42501';
  END IF;
  IF (to_jsonb(NEW)-ARRAY['stage','status','attempt_started_at','lease_until','next_attempt_at','error_code','document_id','invite_id',
     'original_pdf_key','original_pdf_hash','signed_pdf_key','signed_pdf_hash','history_key','history_hash','completed_at','updated_at'])
    IS DISTINCT FROM
   (to_jsonb(OLD)-ARRAY['stage','status','attempt_started_at','lease_until','next_attempt_at','error_code','document_id','invite_id',
     'original_pdf_key','original_pdf_hash','signed_pdf_key','signed_pdf_hash','history_key','history_hash','completed_at','updated_at']) THEN
   RAISE EXCEPTION 'Signing intent and snapshot are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='COMPLETED' AND (to_jsonb(NEW)-ARRAY['lease_until','next_attempt_at','updated_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['lease_until','next_attempt_at','updated_at']) THEN
   RAISE EXCEPTION 'Completed signature evidence is immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_commercial_signing_write_guard BEFORE INSERT OR UPDATE ON contract_signing_requests
 FOR EACH ROW EXECUTE FUNCTION orca_commercial_signing_write_guard();

-- New jobs consume only their durable ID events. Existing IAM outbox behavior is preserved.
DO $$ DECLARE definition text; BEGIN
 definition := pg_get_functiondef('public.orca_system_job_allowed(text,text,text)'::regprocedure);
 definition := replace(definition, 'CREATE OR REPLACE FUNCTION public.orca_system_job_allowed(',
   'CREATE FUNCTION public.orca_system_job_allowed_before_ss990(');
 EXECUTE definition;
END $$;
CREATE OR REPLACE FUNCTION orca_system_job_allowed(job text,resource text,operation text) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT (job='commercial_outbox' AND resource='outbox' AND operation IN ('read','update'))
  OR (job='commercial_signnow_receipts' AND resource='outbox' AND operation='create')
  OR public.orca_system_job_allowed_before_ss990(job,resource,operation);
$$;
CREATE POLICY commercial_outbox_type_guard ON outbox_events AS RESTRICTIVE FOR ALL
 USING (current_setting('app.system_job',true) IS DISTINCT FROM 'commercial_outbox'
   OR (aggregate_type='contract' AND type IN ('commercial.signing_requested','commercial.signing_reconcile','commercial.invoice_requested','commercial.plan_change_due')
       AND tenant_id IS NOT NULL AND owner_scope='TENANT'))
 WITH CHECK (current_setting('app.system_job',true) IS DISTINCT FROM 'commercial_outbox'
   OR (aggregate_type='contract' AND type IN ('commercial.signing_requested','commercial.signing_reconcile','commercial.invoice_requested','commercial.plan_change_due')
       AND tenant_id IS NOT NULL AND owner_scope='TENANT'));
CREATE POLICY commercial_webhook_outbox_guard ON outbox_events AS RESTRICTIVE FOR ALL
 USING(current_setting('app.system_job',true) IS DISTINCT FROM 'commercial_signnow_receipts')
 WITH CHECK(current_setting('app.system_job',true) IS DISTINCT FROM 'commercial_signnow_receipts' OR
  (type='commercial.signing_requested' AND aggregate_type='contract' AND owner_scope='TENANT' AND EXISTS
   (SELECT 1 FROM contract_signing_requests s WHERE s.contract_id=aggregate_id AND s.tenant_id=outbox_events.tenant_id AND orca_signnow_receipt_lookup(s.document_id,s.provider_environment))));

CREATE FUNCTION orca_commercial_contract_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE terms commercial_agreements; proof contract_signing_requests;
BEGIN
 IF current_setting('app.actor_scope',true)='PLATFORM'
  AND NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) THEN
  RAISE EXCEPTION 'Only Admin may configure custom contracts' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND OLD.status IN ('ACCEPTED','CONFIRMED','TERMINATING','TERMINATED')
  AND (to_jsonb(NEW)-ARRAY['status','closure_requested_at','version','updated_at']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['status','closure_requested_at','version','updated_at']) THEN
  RAISE EXCEPTION 'Accepted commercial terms are immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.agreement_id IS NOT NULL AND NEW.contract_kind='STANDARD' THEN
  SELECT * INTO terms FROM commercial_agreements WHERE id=NEW.agreement_id;
  IF NOT FOUND OR terms.version_ref<>NEW.agreement_version_ref OR terms.plan_version_id<>NEW.plan_version_id
    OR terms.service_tariff_version_id<>NEW.service_tariff_version_id OR terms.freight_tariff_version_id<>NEW.freight_tariff_version_id
    OR terms.credit_limit_vnd<>NEW.credit_limit_vnd OR terms.deposit_required_vnd<>NEW.deposit_required_vnd OR terms.claim_cap_vnd<>NEW.claim_cap_vnd THEN
   RAISE EXCEPTION 'Standard terms must match their published agreement' USING ERRCODE='23514';
  END IF;
  IF NEW.status='ACCEPTED' THEN
   SELECT * INTO proof FROM contract_signing_requests WHERE tenant_id=NEW.tenant_id AND contract_id=NEW.id AND status='COMPLETED';
   IF NOT FOUND OR proof.created_by_user_id IS DISTINCT FROM NEW.accepted_by_user_id OR proof.signed_pdf_key IS DISTINCT FROM NEW.signed_evidence_key THEN
    RAISE EXCEPTION 'Standard acceptance requires verified signature evidence' USING ERRCODE='23514';
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_commercial_contract_write_guard BEFORE INSERT OR UPDATE ON seller_contracts
 FOR EACH ROW EXECUTE FUNCTION orca_commercial_contract_write_guard();

CREATE POLICY commercial_acceptance_job_guard ON contract_acceptances AS RESTRICTIVE FOR ALL
 USING (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true))
 WITH CHECK (NOT public.orca_commercial_worker_scope(tenant_id) OR contract_id::text=current_setting('app.job_id',true));

CREATE FUNCTION orca_commercial_acceptance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE proof contract_signing_requests; contract seller_contracts;
BEGIN
 IF NOT public.orca_commercial_worker_scope(NEW.tenant_id) OR current_setting('app.system_job',true)<>'commercial_signing' THEN
  RAISE EXCEPTION 'Acceptance is created only by the scoped signature verifier' USING ERRCODE='42501';
 END IF;
 SELECT * INTO proof FROM contract_signing_requests WHERE id=NEW.signing_request_id AND tenant_id=NEW.tenant_id AND contract_id=NEW.contract_id;
 SELECT * INTO contract FROM seller_contracts WHERE id=NEW.contract_id AND tenant_id=NEW.tenant_id;
 IF proof.status IS DISTINCT FROM 'COMPLETED' OR proof.created_by_user_id IS DISTINCT FROM NEW.user_id
  OR proof.snapshot_hash IS DISTINCT FROM NEW.snapshot_hash OR proof.signed_pdf_hash IS DISTINCT FROM NEW.signed_pdf_hash
  OR proof.history_hash IS DISTINCT FROM NEW.history_hash OR contract.agreement_version_ref IS DISTINCT FROM NEW.agreement_version_ref THEN
  RAISE EXCEPTION 'Acceptance must match verified immutable evidence' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_commercial_acceptance_guard BEFORE INSERT ON contract_acceptances FOR EACH ROW EXECUTE FUNCTION orca_commercial_acceptance_guard();

CREATE POLICY commercial_invoice_line_job_guard ON invoice_lines AS RESTRICTIVE FOR ALL
 USING (NOT public.orca_commercial_worker_scope(tenant_id) OR EXISTS (SELECT 1 FROM invoices i WHERE i.id=invoice_id AND i.tenant_id=invoice_lines.tenant_id AND i.contract_id::text=current_setting('app.job_id',true)))
 WITH CHECK (NOT public.orca_commercial_worker_scope(tenant_id) OR EXISTS (SELECT 1 FROM invoices i WHERE i.id=invoice_id AND i.tenant_id=invoice_lines.tenant_id AND i.contract_id::text=current_setting('app.job_id',true)));
CREATE POLICY commercial_ledger_job_guard ON seller_ledger_entries AS RESTRICTIVE FOR ALL
 USING (NOT public.orca_commercial_worker_scope(tenant_id) OR (current_setting('app.system_job',true)='commercial_invoice' AND source_id::text=current_setting('app.job_id',true) AND source_type='ONBOARDING_PLAN_FEE' AND account_kind='OPERATING' AND entry_type='FEE' AND signed_amount_vnd<0 AND component_key='INITIAL'))
 WITH CHECK (NOT public.orca_commercial_worker_scope(tenant_id) OR (current_setting('app.system_job',true)='commercial_invoice' AND source_id::text=current_setting('app.job_id',true) AND source_type='ONBOARDING_PLAN_FEE' AND account_kind='OPERATING' AND entry_type='FEE' AND signed_amount_vnd<0 AND component_key='INITIAL'));

CREATE FUNCTION orca_commercial_agreement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT public.orca_has_platform_role(ARRAY['ORCA_ADMIN']) THEN
  RAISE EXCEPTION 'Commercial publishing is Admin only' USING ERRCODE='42501';
 END IF;
 IF TG_OP='UPDATE' AND (to_jsonb(NEW)-'retired_at') IS DISTINCT FROM (to_jsonb(OLD)-'retired_at') THEN
  RAISE EXCEPTION 'Published agreement content is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Published agreements cannot be deleted' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER orca_commercial_agreement_immutable BEFORE INSERT OR UPDATE OR DELETE ON commercial_agreements
 FOR EACH ROW EXECUTE FUNCTION orca_commercial_agreement_immutable();

DO $$ DECLARE human_role text; BEGIN
 FOREACH human_role IN ARRAY ARRAY['app_user','smartchain_app'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=human_role) THEN
   EXECUTE format('GRANT SELECT,INSERT ON commercial_agreements,contract_signing_requests,contract_acceptances,seller_plan_changes TO %I',human_role);
   EXECUTE format('GRANT UPDATE (retired_at) ON commercial_agreements TO %I',human_role);
   EXECUTE format('GRANT UPDATE (status) ON seller_plan_changes TO %I',human_role);
   EXECUTE format('GRANT SELECT,INSERT ON signnow_event_receipts TO %I',human_role);
  END IF;
 END LOOP;
END $$;

-- A bank transaction verified through different adapters must not be posted twice.
CREATE UNIQUE INDEX commercial_verified_bank_effect_unique ON payment_transactions(environment,merchant_ref,bank_reference)
 WHERE status='VERIFIED' AND bank_reference IS NOT NULL;

COMMIT;
