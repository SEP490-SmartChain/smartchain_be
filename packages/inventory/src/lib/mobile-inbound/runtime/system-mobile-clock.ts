import { Injectable } from '@nestjs/common';

import type { MobileClockPort } from '../shared';

/** Runtime clock for the mobile-inbound slice; tests inject a fixed clock. */
@Injectable()
export class SystemMobileClock implements MobileClockPort {
  nowIso(): string {
    return new Date().toISOString();
  }
}
