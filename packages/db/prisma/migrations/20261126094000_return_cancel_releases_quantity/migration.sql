-- A cancelled return request releases its quantity back to the original pick provenance. The
-- source cap trigger previously summed every prior return line, including cancelled requests.
BEGIN;
SET LOCAL lock_timeout='10s';

DO $$ DECLARE d text;
 old_text text:=$t$SELECT coalesce(sum(requested_qty),0) INTO prior FROM public.return_lines WHERE tenant_id=NEW.tenant_id AND fulfillment_item_lot_id=NEW.fulfillment_item_lot_id AND id<>NEW.id;$t$;
BEGIN
 SELECT pg_get_functiondef('public.orca_return_source_cap()'::regprocedure) INTO d;
 IF position(old_text IN d)=0 THEN RAISE EXCEPTION 'Expected prior return quantity query was not found'; END IF;
 d=replace(d,old_text,$t$SELECT coalesce(sum(l.requested_qty),0) INTO prior FROM public.return_lines l JOIN public.return_orders ro ON ro.id=l.return_order_id AND ro.tenant_id=l.tenant_id WHERE l.tenant_id=NEW.tenant_id AND l.fulfillment_item_lot_id=NEW.fulfillment_item_lot_id AND l.id<>NEW.id AND ro.status<>'CANCELLED';$t$);
 EXECUTE d;
END $$;

COMMIT;
