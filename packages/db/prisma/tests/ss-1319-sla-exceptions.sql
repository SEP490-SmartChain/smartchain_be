-- Synthetic fixtures only; SS-1319 SLA overdue detection. Run after ss-1288-settlement-streaming.sql.
BEGIN;
UPDATE warehouses SET time_zone='Asia/Ho_Chi_Minh',cutoff_minute=840,working_days=ARRAY[1,2,3,4,5],closed_dates=ARRAY['2026-10-26'] WHERE id='00000400-0000-0000-0000-000000000001';
UPDATE fulfillment_orders SET status='PACKED' WHERE id='00001050-0000-0000-0000-000000000002';
INSERT INTO packing_records(id,tenant_id,fulfillment_order_id,content_verified_at,actual_weight_g,actual_length_cm,actual_width_cm,actual_height_cm,packed_by_platform_user_id,packed_at,warehouse_id,updated_at)
 VALUES('00006500-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002',now(),500,10,10,10,'00000300-0000-0000-0000-000000000004',now(),'00000400-0000-0000-0000-000000000001',now());
INSERT INTO shipments(id,tenant_id,fulfillment_order_id,warehouse_id,packing_record_id,carrier_id,service_id,carrier_account_id,chargeable_weight_g,shipping_fee,status,tracking_number,booking_ref,booking_state,cod_amount_vnd,rating_snapshot,dispatch_snapshot,purchase_expected_fee_vnd,seller_freight_snapshot_vnd,updated_at,last_event_at)
 VALUES('00006510-0000-4000-8000-000000000001','00000100-0000-0000-0000-000000000001','00001050-0000-0000-0000-000000000002','00000400-0000-0000-0000-000000000001','00006500-0000-4000-8000-000000000001','00001000-0000-0000-0000-000000000001','00001010-0000-0000-0000-000000000001','00001020-0000-0000-0000-000000000001',500,19000,'IN_TRANSIT','TRACK-SLA-1','s7-sla','CONFIRMED',0,'{"test":true}','{"test":true}',19000,25000,now(),'2026-10-17T01:00:00Z');

-- Deadlines: cut-off 14:00 Asia/Ho_Chi_Minh, Monday-Friday, 2026-10-26 closed.
SELECT orca_test_assert(orca_sla_handover_deadline('00000400-0000-0000-0000-000000000001','2026-10-21 10:00+07')='2026-10-21 14:00+07','SS-1319 SLA ready before cut-off is due at the same day cut-off');
SELECT orca_test_assert(orca_sla_handover_deadline('00000400-0000-0000-0000-000000000001','2026-10-21 14:00+07')='2026-10-22 14:00+07','SS-1319 SLA ready exactly at cut-off rolls to the next working day');
SELECT orca_test_assert(orca_sla_handover_deadline('00000400-0000-0000-0000-000000000001','2026-10-23 15:00+07')='2026-10-27 14:00+07','SS-1319 SLA after Friday cut-off skips the weekend and a closed Monday');
SELECT orca_test_assert(orca_sla_handover_deadline('00000400-0000-0000-0000-000000000001','2026-10-24 09:00+07')='2026-10-27 14:00+07','SS-1319 SLA ready on a weekend is due on the next open working day');
INSERT INTO warehouse_blackouts(id,warehouse_id,start_at,end_at,reason,updated_at)
 VALUES('00006520-0000-4000-8000-000000000001','00000400-0000-0000-0000-000000000001','2026-10-27 13:00+07','2026-10-27 18:00+07','SLA synthetic downtime',now());
SELECT orca_test_assert(orca_sla_handover_deadline('00000400-0000-0000-0000-000000000001','2026-10-23 15:00+07')='2026-10-28 14:00+07','SS-1319 SLA a cut-off inside downtime moves to the next working day');
SELECT orca_test_assert(orca_sla_handover_deadline('00000400-0000-0000-0000-000000000001','2026-10-27 11:00+07')='2026-10-28 14:00+07','SS-1319 SLA same-day handover is not promised during downtime');

-- Scan: worker-only, idempotent, auto-resolves with evidence.
UPDATE fulfillment_orders SET created_at='2026-10-21 10:00+07',packed_at='2026-10-21 13:00+07',handed_over_at=NULL WHERE id='00001050-0000-0000-0000-000000000002';
UPDATE shipments SET status='IN_TRANSIT',last_event_at='2026-10-20 08:00+07' WHERE id='00006510-0000-4000-8000-000000000001';
SELECT orca_test_error($q$SELECT orca_sla_scan(now(),48)$q$,'42501','SS-1319 SLA scan requires the worker sla_monitor job');
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','sla_monitor',true),set_config('app.job_id','sla-scan',true),
 set_config('app.orca_action','exception.create',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_error($q$SELECT orca_sla_scan(now(),0)$q$,'42501','SS-1319 SLA scan rejects an invalid stall threshold');
SELECT orca_test_assert((orca_sla_scan('2026-10-21 13:59+07',48)->>'openedHandoverOverdue')='0','SS-1319 SLA nothing is overdue before the deadline');
SELECT orca_test_assert((orca_sla_scan('2026-10-21 14:01+07',48)->>'openedHandoverOverdue')::integer>=1,'SS-1319 SLA a packed parcel past cut-off opens a handover exception');
SELECT orca_test_assert((orca_sla_scan('2026-10-21 15:00+07',48)->>'openedHandoverOverdue')='0','SS-1319 SLA re-running the scan does not open a duplicate');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT count(*)=1 FROM operational_exceptions WHERE aggregate_id='00001050-0000-0000-0000-000000000002' AND reason_code='SLA.HANDOVER_OVERDUE' AND status='OPEN'),'SS-1319 SLA exactly one open handover exception per parcel');
UPDATE fulfillment_orders SET handed_over_at='2026-10-21 16:00+07' WHERE id='00001050-0000-0000-0000-000000000002';
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','sla_monitor',true),set_config('app.job_id','sla-scan',true),
 set_config('app.orca_action','exception.create',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((orca_sla_scan('2026-10-21 16:05+07',48)->>'resolved')::integer>=1,'SS-1319 SLA handover resolves the open exception');
SELECT orca_test_assert((orca_sla_scan('2026-10-23 17:00+07',48)->>'openedTrackingStalled')::integer>=1,'SS-1319 SLA no carrier progress for 48 hours after handover opens a stall exception');
SELECT orca_test_assert((orca_sla_scan('2026-10-23 18:00+07',48)->>'openedTrackingStalled')='0','SS-1319 SLA the stall exception is not duplicated');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT status='RESOLVED' AND resolution_ref='AUTO:HANDED_OVER' AND evidence_refs ? 'resolvedAt' FROM operational_exceptions WHERE aggregate_id='00001050-0000-0000-0000-000000000002' AND reason_code='SLA.HANDOVER_OVERDUE'),'SS-1319 SLA auto-resolution keeps evidence');
UPDATE shipments SET last_event_at='2026-10-23 19:00+07' WHERE id='00006510-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','sla_monitor',true),set_config('app.job_id','sla-scan',true),
 set_config('app.orca_action','exception.create',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((orca_sla_scan('2026-10-23 20:00+07',48)->>'resolved')::integer>=1,'SS-1319 SLA new carrier progress resolves the stall exception');
RESET SESSION AUTHORIZATION;
SELECT orca_test_assert((SELECT status='RESOLVED' AND resolution_ref='AUTO:CARRIER_PROGRESS' FROM operational_exceptions WHERE aggregate_id='00006510-0000-4000-8000-000000000001' AND reason_code='SLA.TRACKING_STALLED'),'SS-1319 SLA carrier progress resolution is recorded');
-- UC-104 Ops queue: scoped read, ownership, no duplicate reopen after acknowledgement.
GRANT EXECUTE ON FUNCTION orca_sla_exceptions(boolean,integer,timestamptz),orca_sla_assign_exception(uuid) TO app_user;
UPDATE shipments SET last_event_at='2026-10-20 08:00+07' WHERE id='00006510-0000-4000-8000-000000000001';
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','sla_monitor',true),set_config('app.job_id','sla-scan',true),
 set_config('app.orca_action','exception.create',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_sla_scan('2026-10-25 08:00+07',48);
RESET SESSION AUTHORIZATION;
CREATE TEMP TABLE tmp_sla(id uuid) ON COMMIT DROP;
GRANT SELECT,INSERT ON tmp_sla TO app_user;
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.read',true);
INSERT INTO tmp_sla SELECT id FROM orca_sla_exceptions(true,50,NULL) WHERE aggregate_id='00006510-0000-4000-8000-000000000001' AND reason_code='SLA.TRACKING_STALLED';
SELECT orca_test_assert((SELECT count(*)=1 FROM tmp_sla),'SS-1319 SLA the assigned Ops Dispatcher sees the open stall in their warehouse');
SELECT orca_test_assert((SELECT tracking_number='TRACK-SLA-1' AND stall_hours=48 AND last_progress_at IS NOT NULL AND NOT is_assigned FROM orca_sla_exceptions(true,50,NULL) WHERE id=(SELECT id FROM tmp_sla)),'SS-1319 SLA the queue shows the waybill and the evidence clock');
SELECT orca_test_assert((SELECT count(*)>=1 FROM orca_sla_exceptions(false,50,NULL) WHERE status='RESOLVED'),'SS-1319 SLA history includes auto-resolved breaches');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000004',true);
SELECT orca_test_error($q$SELECT * FROM orca_sla_exceptions(true,50,NULL)$q$,'42501','SS-1319 SLA Warehouse Staff cannot read the Ops queue');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000005',true);
SELECT orca_test_error($q$SELECT * FROM orca_sla_exceptions(true,50,NULL)$q$,'42501','SS-1319 SLA the Accountant cannot read the Ops queue');
-- orca-invariants.sql revoked this Manager's warehouse assignment: revocation hides the queue.
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000003',true);
SELECT orca_test_assert((SELECT count(*)=0 FROM orca_sla_exceptions(true,50,NULL)),'SS-1319 SLA a Manager with a revoked assignment sees no breach');
RESET SESSION AUTHORIZATION;
INSERT INTO platform_user_warehouses(id,platform_user_id,warehouse_id,updated_at)
 VALUES('00006530-0000-4000-8000-000000000001','00000300-0000-0000-0000-000000000003','00000400-0000-0000-0000-000000000001',now());
SET SESSION AUTHORIZATION app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),set_config('app.platform_user','00000300-0000-0000-0000-000000000003',true),
 set_config('app.seller_user','',true),set_config('app.current_tenant','',true),set_config('app.orca_action','shipment.read',true);
SELECT orca_test_assert((SELECT count(*)>=1 FROM orca_sla_exceptions(true,50,NULL)),'SS-1319 SLA the assigned Warehouse Manager reads the queue');
SELECT set_config('app.orca_action','shipment.update',true);
SELECT orca_test_error($q$SELECT orca_sla_assign_exception((SELECT id FROM tmp_sla))$q$,'42501','SS-1319 SLA a Warehouse Manager does not take Ops ownership');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000002',true);
SELECT orca_test_assert((orca_sla_assign_exception((SELECT id FROM tmp_sla))->>'status')='ASSIGNED','SS-1319 SLA the Ops Dispatcher takes ownership');
SELECT orca_test_assert((orca_sla_assign_exception((SELECT id FROM tmp_sla))->>'status')='ASSIGNED','SS-1319 SLA taking ownership again is idempotent');
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000001',true);
SELECT orca_test_error($q$SELECT orca_sla_assign_exception((SELECT id FROM tmp_sla))$q$,'23505','SS-1319 SLA another operator cannot steal an assigned breach');
SELECT orca_test_error($q$SELECT orca_sla_assign_exception('00000000-0000-4000-8000-00000000dead')$q$,'P0002','SS-1319 SLA an unknown breach is not found');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION orca_worker_app;
SELECT set_config('app.actor_scope','SYSTEM',true),set_config('app.system_job','sla_monitor',true),set_config('app.job_id','sla-scan',true),
 set_config('app.orca_action','exception.create',true),set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true);
SELECT orca_test_assert((orca_sla_scan('2026-10-25 09:00+07',48)->>'openedTrackingStalled')='0','SS-1319 SLA an acknowledged breach is not reopened as a duplicate');
RESET SESSION AUTHORIZATION;
ROLLBACK;
