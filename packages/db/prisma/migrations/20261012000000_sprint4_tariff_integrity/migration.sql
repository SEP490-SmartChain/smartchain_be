-- No migration is applied to the project database by this change.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE carrier_rate_cards
  ADD COLUMN group_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN status "TariffStatus" NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN min_weight_g integer NOT NULL DEFAULT 0,
  ADD COLUMN volume_tier_min integer NOT NULL DEFAULT 0,
  ADD COLUMN volume_tier_max integer;
CREATE INDEX carrier_rate_cards_group_id_idx ON carrier_rate_cards(group_id);
CREATE UNIQUE INDEX carrier_rate_cards_group_id_min_weight_g_key ON carrier_rate_cards(group_id,min_weight_g);
ALTER TABLE carrier_rate_cards ADD CONSTRAINT published_purchase_policy_ready CHECK (
  status<>'PUBLISHED' OR (coalesce(rounding_policy->>'version'='1',false)
    AND base_price=trunc(base_price) AND step_price=trunc(step_price)));
ALTER TABLE seller_freight_tariff_versions ADD COLUMN revision integer NOT NULL DEFAULT 1;
-- Legacy cards remain drafts until their policy/coverage has been explicitly reviewed.
ALTER TABLE carrier_rate_cards ADD CONSTRAINT purchase_card_bounds CHECK (
  min_weight_g>=0 AND base_weight_g>0 AND step_weight_g>0 AND base_price>=0 AND step_price>=0
  AND (max_weight_g IS NULL OR max_weight_g>min_weight_g)
  AND volume_tier_min>=0 AND (volume_tier_max IS NULL OR volume_tier_max>volume_tier_min)
  AND (effective_to IS NULL OR effective_to>effective_at));
ALTER TABLE carrier_rate_cards ADD CONSTRAINT purchase_card_no_overlap EXCLUDE USING gist (
  carrier_id WITH =,service_id WITH =,zone WITH =,
  int4range(min_weight_g,max_weight_g,'[)') WITH &&,
  int4range(volume_tier_min,volume_tier_max,'[)') WITH &&,
  tstzrange(effective_at,effective_to,'[)') WITH &&
) WHERE (status='PUBLISHED' AND deleted_at IS NULL AND tenant_id IS NULL);
ALTER TABLE seller_freight_tariff_versions ADD CONSTRAINT seller_freight_effective_no_overlap EXCLUDE USING gist (
  code WITH =,tstzrange(effective_from,effective_to,'[)') WITH &&
) WHERE (status='PUBLISHED');
ALTER TABLE seller_freight_tariff_lines ADD CONSTRAINT seller_freight_band_no_overlap EXCLUDE USING gist (
  tariff_version_id WITH =,direction WITH =,lane_code WITH =,
  int4range(min_weight_g,max_weight_g,'[)') WITH &&
);
CREATE TRIGGER purchase_card_immutable BEFORE UPDATE OR DELETE ON carrier_rate_cards
FOR EACH ROW EXECUTE FUNCTION orca_price_version_guard();
