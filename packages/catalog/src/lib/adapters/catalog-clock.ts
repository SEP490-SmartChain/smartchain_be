import { Injectable } from '@nestjs/common';

@Injectable()
export class CatalogClock {
  now(): Date {
    return new Date();
  }
}
