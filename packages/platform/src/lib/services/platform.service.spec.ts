import { PlatformService } from './platform.service';

describe('PlatformService', () => {
  let service: PlatformService;

  beforeEach(() => {
    service = new PlatformService();
  });

  it('instantiates successfully', () => {
    expect(service).toBeDefined();
  });
});
