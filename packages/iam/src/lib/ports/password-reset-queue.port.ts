import type { ResetCommand } from '../domain/password-reset.types';

export abstract class PasswordResetQueue {
  abstract enqueue(command: ResetCommand): Promise<void>;
}
