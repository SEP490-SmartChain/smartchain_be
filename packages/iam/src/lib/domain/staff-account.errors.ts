import { ApplicationError } from '@smartchain/shared';

export function invalidAvatarReference(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'IAM.AVATAR_REFERENCE_INVALID',
    message:
      'Avatar must be an HTTPS URL or an avatar object owned by the target user.',
    messageKey: 'iam.avatarReferenceInvalid',
  });
}
