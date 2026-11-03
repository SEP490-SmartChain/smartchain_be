-- Disposable fixture only, populated by orca-invariants.sql.
BEGIN;
SET LOCAL ROLE app_user;
SELECT set_config('app.actor_scope','PLATFORM',true),
  set_config('app.platform_user','00000300-0000-0000-0000-000000000003',true),
  set_config('app.seller_user','',true), set_config('app.current_tenant','',true),
  set_config('app.orca_action','profile.update',true);

UPDATE platform_users SET phone='0901234567',
  avatar_url='platform/users/00000300-0000-0000-0000-000000000003/avatars/avatar.webp'
  WHERE id='00000300-0000-0000-0000-000000000003';
SELECT orca_test_assert((SELECT phone='0901234567' AND avatar_url IS NOT NULL FROM platform_users WHERE id='00000300-0000-0000-0000-000000000003'), 'Manager own profile is persisted without a seller');
INSERT INTO outbox_events(id,owner_scope,tenant_id,aggregate_type,aggregate_id,type,payload,updated_at)
  VALUES(gen_random_uuid(),'PLATFORM',NULL,'platform_user','00000300-0000-0000-0000-000000000003','platform_user.profile_updated','{"version":"1.0"}',now());

SELECT orca_test_error('UPDATE platform_users SET phone=''0900000000'' WHERE id=''00000300-0000-0000-0000-000000000004''', '42501', 'Cannot update another platform profile');
SELECT orca_test_error('UPDATE platform_users SET status=''LOCKED'' WHERE id=''00000300-0000-0000-0000-000000000003''', '42501', 'Profile update cannot change account status');
SELECT orca_test_error('UPDATE platform_users SET password_hash=''changed'' WHERE id=''00000300-0000-0000-0000-000000000003''', '42501', 'Profile update cannot change credentials');
SELECT orca_test_error('INSERT INTO outbox_events(id,owner_scope,tenant_id,aggregate_type,aggregate_id,type,payload,updated_at) VALUES(gen_random_uuid(),''PLATFORM'',NULL,''platform_user'',''00000300-0000-0000-0000-000000000004'',''platform_user.profile_updated'',''{}'',now())', '42501', 'Cannot audit another platform profile');

UPDATE platform_users SET avatar_url=NULL WHERE id='00000300-0000-0000-0000-000000000003';
SELECT orca_test_assert((SELECT avatar_url IS NULL FROM platform_users WHERE id='00000300-0000-0000-0000-000000000003'), 'Own avatar can be removed');
ROLLBACK;
