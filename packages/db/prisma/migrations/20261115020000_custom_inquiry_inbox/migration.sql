CREATE POLICY commercial_custom_inquiry_admin_inbox ON tenant_settings
  FOR SELECT USING (
    current_setting('app.actor_scope', true) = 'PLATFORM'
    AND current_setting('app.orca_action', true) = 'contract.read'
    AND public.orca_has_platform_role(ARRAY['ORCA_ADMIN'])
    AND key LIKE 'commercial.customInquiry.%'
    AND deleted_at IS NULL
  );
