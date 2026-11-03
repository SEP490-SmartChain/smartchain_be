import { Injectable } from '@nestjs/common';

@Injectable()
export class BillingClock {
  now(): Date {
    return new Date();
  }
}
