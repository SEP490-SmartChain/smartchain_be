ALTER TABLE commercial_agreements
  ADD COLUMN requires_admin_signature BOOLEAN NOT NULL DEFAULT FALSE;
