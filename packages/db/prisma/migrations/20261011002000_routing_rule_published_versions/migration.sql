BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE routing_rules ADD COLUMN published_version integer;
ALTER TABLE routing_rules ADD CONSTRAINT routing_rule_published_version_positive
  CHECK (published_version IS NULL OR (published_version > 0 AND published_version <= current_version));
ALTER TABLE routing_rules ADD CONSTRAINT routing_rule_published_version_fk
  FOREIGN KEY (id, published_version) REFERENCES routing_rule_versions(rule_id, version)
  DEFERRABLE INITIALLY DEFERRED;
-- Existing rules have no verified publication evidence. Preserve them with a null pointer;
-- the new loader only evaluates explicitly published platform versions.
CREATE FUNCTION orca_rule_version_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.ownership_scope = 'PLATFORM' THEN
    RAISE EXCEPTION 'Published policy history is append-only' USING ERRCODE = '23514';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER orca_rule_version_immutable
  BEFORE UPDATE OR DELETE ON routing_rule_versions
  FOR EACH ROW EXECUTE FUNCTION orca_rule_version_immutable();
-- A version inherits its parent's scope; its nullable warehouse column cannot widen Ops access.
CREATE POLICY orca_rule_version_parent_read ON routing_rule_versions AS RESTRICTIVE FOR SELECT
  USING (ownership_scope <> 'PLATFORM' OR EXISTS (
    SELECT 1 FROM routing_rules r WHERE r.id = rule_id AND r.ownership_scope = 'PLATFORM' AND r.tenant_id IS NULL
  ));
CREATE POLICY orca_rule_version_parent_create ON routing_rule_versions AS RESTRICTIVE FOR INSERT
  WITH CHECK (ownership_scope <> 'PLATFORM' OR (
    tenant_id IS NULL AND created_by IS NULL
    AND created_by_platform_user_id = nullif(current_setting('app.platform_user',true),'')::uuid
    AND EXISTS (SELECT 1 FROM routing_rules r WHERE r.id = rule_id AND r.ownership_scope = 'PLATFORM' AND r.tenant_id IS NULL)
  ));
CREATE INDEX routing_rules_platform_effective_idx
  ON routing_rules(kind, published_version, id)
  WHERE ownership_scope = 'PLATFORM' AND deleted_at IS NULL AND is_active AND published_version IS NOT NULL;
COMMIT;
