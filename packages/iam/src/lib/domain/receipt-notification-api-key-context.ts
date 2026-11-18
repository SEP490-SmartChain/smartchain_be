import type { OrcaTenantRlsContext } from '@orca/db';

import type { ApiKeyPrincipal } from './api-key.types';
import { forbidden } from './auth.errors';

/** Explicit Owner delegation recorded at key issuance, not an interactive login. */
export function receiptNotificationApiKeyContext(
  client: ApiKeyPrincipal,
  action: 'asn_notification.read' | 'asn_notification.update',
): OrcaTenantRlsContext & { readonly notificationApiKeyId: string } {
  if (
    client.scopes.length !== 1 ||
    client.scopes[0] !== 'notifications:deliver' ||
    !client.notificationOwnerUserId
  )
    throw forbidden();
  return {
    actorScope: 'TENANT',
    sellerUserId: client.notificationOwnerUserId,
    tenantId: client.tenantId,
    action,
    notificationApiKeyId: client.apiKeyId,
  };
}
