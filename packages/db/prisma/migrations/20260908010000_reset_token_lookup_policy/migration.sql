-- Allow pre-authentication single-token lookup for password reset confirmation.
-- Constrained to type 'PASSWORD_RESET' and the transaction-scoped app.reset_token_id setting.
CREATE POLICY reset_token_lookup ON user_tokens FOR SELECT USING (
  type = 'PASSWORD_RESET'
  AND id = nullif(current_setting('app.reset_token_id', true), '')::uuid
);
