import { Injectable } from '@nestjs/common';

@Injectable()
export class InventoryClock {
  now(): Date {
    return new Date();
  }
}
