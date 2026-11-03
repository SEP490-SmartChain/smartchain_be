#!/bin/sh
set -eu
if [ "${ORCA_DISPOSABLE_DB:-}" != "1" ]; then exit 1; fi

context="SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','PLATFORM',true);
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000004',true);
SELECT set_config('app.warehouse','00000400-0000-0000-0000-000000000001',true);
SELECT set_config('app.orca_action','inventory.create',true);"

for seller in 1 2; do
  cat >"/tmp/orca-bin-$seller.sql" <<SQL
BEGIN;
$context
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-00000000000$seller',true);
INSERT INTO inventory_stocks(id,tenant_id,warehouse_id,product_id,lot_id,bin_id,on_hand_qty,reserved_qty,stock_state,unit_weight_g,unit_volume_m3,updated_at)
VALUES ('00000701-0000-0000-0000-00000000000$seller','00000100-0000-0000-0000-00000000000$seller',
 '00000400-0000-0000-0000-000000000001','00000500-0000-0000-0000-00000000000$seller',
 '00000600-0000-0000-0000-00000000000$seller','00000420-0000-0000-0000-000000000004',1,0,'SELLABLE',10,0.001,now());
SELECT pg_sleep(0.2);
COMMIT;
SQL
done
psql -X -qAt -v ON_ERROR_STOP=1 -d orca_fresh -f /tmp/orca-bin-1.sql >/tmp/orca-bin-1.log 2>&1 &
first=$!
psql -X -qAt -v ON_ERROR_STOP=1 -d orca_fresh -f /tmp/orca-bin-2.sql >/tmp/orca-bin-2.log 2>&1 &
second=$!
first_result=0;second_result=0
wait "$first" || first_result=$?
wait "$second" || second_result=$?
if { [ "$first_result" = 0 ] && [ "$second_result" = 0 ]; } || { [ "$first_result" != 0 ] && [ "$second_result" != 0 ]; }; then
  cat /tmp/orca-bin-1.log /tmp/orca-bin-2.log; exit 1
fi
grep -q 'Bin already belongs to another seller' /tmp/orca-bin-1.log /tmp/orca-bin-2.log
psql -X -qAt -v ON_ERROR_STOP=1 -d orca_fresh -c "SELECT orca_test_assert((SELECT count(DISTINCT tenant_id) FROM inventory_stocks WHERE bin_id='00000420-0000-0000-0000-000000000004' AND on_hand_qty>0)=1,'Two Sellers racing for one bin have exactly one owner');" >/dev/null

psql -X -qAt -v ON_ERROR_STOP=1 -d orca_fresh -c "UPDATE inventory_stocks SET on_hand_qty=1,reserved_qty=0 WHERE id='00000700-0000-0000-0000-000000000001';" >/dev/null
cat >/tmp/orca-last-unit.sql <<SQL
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','PLATFORM',true);
SELECT set_config('app.platform_user','00000300-0000-0000-0000-000000000004',true);
SELECT set_config('app.warehouse','00000400-0000-0000-0000-000000000001',true);
SELECT set_config('app.current_tenant','00000100-0000-0000-0000-000000000001',true);
SELECT set_config('app.orca_action','inventory.update',true);
UPDATE inventory_stocks SET reserved_qty=reserved_qty+1
WHERE id='00000700-0000-0000-0000-000000000001' AND reserved_qty<on_hand_qty RETURNING 'UNIT_RESERVED';
COMMIT;
SQL
orca_worker_pids=''
i=1
while [ "$i" -le 100 ]; do
  psql -X -qAt -v ON_ERROR_STOP=1 -d orca_fresh -f /tmp/orca-last-unit.sql >"/tmp/orca-last-unit-$i.log" 2>&1 &
  orca_worker_pids="$orca_worker_pids $!"
  i=$((i+1))
done
for pid in $orca_worker_pids; do wait "$pid"; done
reserved_count=$(grep -h '^UNIT_RESERVED$' /tmp/orca-last-unit-*.log | wc -l | tr -d ' ')
if [ "$reserved_count" != 1 ]; then echo "Unexpected reservation winners: $reserved_count"; exit 1; fi
psql -X -qAt -v ON_ERROR_STOP=1 -d orca_fresh -c "SELECT orca_test_assert((SELECT reserved_qty=1 AND available_qty=0 FROM inventory_stocks WHERE id='00000700-0000-0000-0000-000000000001'),'100 concurrent transactions reserve the last unit once');" >/dev/null
