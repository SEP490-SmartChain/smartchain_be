import {
  COLLECTIONS,
  type CollectionMap,
  type CollectionName,
  type CollectionPort,
  type ContentPersistence,
  MobileInboundDomainError,
} from './entities';

export const CONTENT_PERSISTENCE_TOKEN = Symbol('CONTENT_PERSISTENCE_TOKEN');
export const MOBILE_CLOCK_TOKEN = Symbol('MOBILE_CLOCK_TOKEN');

export interface MobileClockPort {
  nowIso(): string;
}

class InMemoryCollectionPort<T extends { readonly id: string }>
  implements CollectionPort<T>
{
  constructor(private readonly store: Map<string, T>) {}

  async findById(id: string): Promise<T | null> {
    return this.store.get(id) ?? null;
  }

  async findOne(predicate: (doc: T) => boolean): Promise<T | null> {
    for (const doc of this.store.values()) {
      if (predicate(doc)) {
        return doc;
      }
    }
    return null;
  }

  async findMany(predicate: (doc: T) => boolean): Promise<readonly T[]> {
    const results: T[] = [];
    for (const doc of this.store.values()) {
      if (predicate(doc)) {
        results.push(doc);
      }
    }
    return results;
  }

  async insert(doc: T): Promise<T> {
    if (this.store.has(doc.id)) {
      throw new MobileInboundDomainError(
        409,
        'INBOUND.DUPLICATE_DOCUMENT_ID',
        `Document ${doc.id} already exists.`,
      );
    }
    this.store.set(doc.id, doc);
    return doc;
  }

  async update(id: string, updater: (current: T) => T): Promise<T> {
    const existing = this.store.get(id);
    if (!existing) {
      throw new MobileInboundDomainError(
        404,
        'INBOUND.DOCUMENT_NOT_FOUND',
        `Document ${id} does not exist.`,
      );
    }
    const updated = updater(existing);
    this.store.set(id, updated);
    return updated;
  }
}

export class InMemoryContentPersistence implements ContentPersistence {
  private readonly stores = new Map<
    CollectionName,
    Map<string, CollectionMap[CollectionName]>
  >();

  constructor() {
    for (const name of Object.values(COLLECTIONS)) {
      this.stores.set(name, new Map());
    }
  }

  collection<K extends keyof CollectionMap>(
    name: K,
  ): CollectionPort<CollectionMap[K]> {
    let store = this.stores.get(name);
    if (!store) {
      store = new Map();
      this.stores.set(name, store);
    }
    return new InMemoryCollectionPort(
      store as unknown as Map<string, CollectionMap[K]>,
    );
  }

  async runInTransaction<R>(
    fn: (tx: ContentPersistence) => Promise<R>,
  ): Promise<R> {
    // Snapshot all maps so rollback on error is atomic
    const snapshot = new Map<
      CollectionName,
      Map<string, CollectionMap[CollectionName]>
    >();
    for (const [k, v] of this.stores.entries()) {
      snapshot.set(k, new Map(v));
    }
    try {
      return await fn(this);
    } catch (err) {
      this.stores.clear();
      for (const [k, v] of snapshot.entries()) {
        this.stores.set(k, v);
      }
      throw err;
    }
  }
}

export interface CreateTestAppOptions<TControllers, TProviders> {
  readonly controllers: readonly TControllers[];
  readonly providers: readonly TProviders[];
  readonly nowIso?: string;
}

export interface TestAppHarness {
  readonly persistence: InMemoryContentPersistence;
  readonly clock: MobileClockPort;
  get<T>(typeOrToken: new (...args: never[]) => T): T;
}

export function createTestApp<
  TControllers extends new (...args: never[]) => object,
  TProviders extends new (...args: never[]) => object,
>(options: CreateTestAppOptions<TControllers, TProviders>): TestAppHarness {
  const persistence = new InMemoryContentPersistence();
  const currentIso = options.nowIso ?? '2026-11-15T10:00:00.000Z';
  const clock: MobileClockPort = {
    nowIso: () => currentIso,
  };

  const instances = new Map<unknown, unknown>();
  instances.set(CONTENT_PERSISTENCE_TOKEN, persistence);
  instances.set(MOBILE_CLOCK_TOKEN, clock);

  for (const ProviderCls of options.providers) {
    const Ctor = ProviderCls as unknown as new (
      p: ContentPersistence,
      c: MobileClockPort,
    ) => unknown;
    const instance = new Ctor(persistence, clock);
    instances.set(ProviderCls, instance);
  }

  for (const ControllerCls of options.controllers) {
    const providerInstances = options.providers.map((p) => instances.get(p));
    const Ctor = ControllerCls as unknown as new (
      ...deps: unknown[]
    ) => unknown;
    const instance = new Ctor(...providerInstances, persistence, clock);
    instances.set(ControllerCls, instance);
  }

  return {
    persistence,
    clock,
    get<T>(typeOrToken: new (...args: never[]) => T): T {
      const found = instances.get(typeOrToken);
      if (!found) {
        throw new Error(
          `Type or token ${typeOrToken.name} not registered in createTestApp`,
        );
      }
      return found as T;
    },
  };
}
