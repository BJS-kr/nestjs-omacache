// Compile-time tests. Nothing here runs: the compiler is the test. Every
// `@ts-expect-error` fails the build when the line below it stops being an
// error, and every other line fails it when it becomes one.
import { it } from "node:test";
import { Cache, DAY, DefaultStorage, ICacheStorage, MINUTE } from "..";
import type {
  AsyncMethodDecorator,
  BustOptions,
  BustTarget,
  CacheFactory,
  NoArgsAsyncMethodDecorator,
  PersistentDefaults,
  PersistentOptions,
  TemporalDecorator,
  TemporalDefaults,
  TemporalOptions,
} from "..";

export const neverCalled = () => {
  const cache = Cache({ storage: new DefaultStorage() });
  const Temporal = cache.temporal();
  const TemporalWithDefault = cache.temporal({ ttl: MINUTE });
  const Persistent = cache.persistent({ required: true });
  const Bust = cache.bust();

  const heldOptions: TemporalOptions = { key: "t", ttl: MINUTE, paramIndex: [0] };
  const withTtl = (o: TemporalOptions) => Temporal(o);

  class Allowed {
    @Temporal(heldOptions)
    async fromHeldOptions(id: number) {
      return id;
    }

    @withTtl({ key: "u", ttl: MINUTE, paramIndex: [0] })
    async fromHelper(id: number) {
      return id;
    }

    @Temporal({ key: "a", ttl: MINUTE, paramIndex: [0] })
    async temporal(id: number) {
      return id;
    }

    @TemporalWithDefault({ key: "b" })
    async temporalFromDefault() {
      return 1;
    }

    @TemporalWithDefault({ key: "c", ttl: DAY })
    async temporalOverriding() {
      return 1;
    }

    @Persistent({ key: "d", refreshInterval: DAY, required: false })
    async persistent() {
      return 1;
    }

    @Bust({ key: "a", paramIndex: [0], addition: [{ key: "b", bustAllChildren: true }] })
    async bust(id: number) {
      return id;
    }

    @Temporal({ key: "d", ttl: MINUTE, paramIndex: [0], deadline: 5_000 })
    async withDeadline(id: number) {
      return id;
    }

    @Persistent({ key: "pd", deadline: Infinity })
    async persistentWithDeadline() {
      return 1;
    }

    @Temporal({ key: "r", ttl: MINUTE, paramIndex: [] })
    async sharedOnPurpose(id: number) {
      return id;
    }

    // One entry for every call is the user's choice: no paramIndex is accepted on any method.
    @Temporal({ key: "q", ttl: MINUTE })
    async sharedWithoutParamIndex(id: number) {
      return id;
    }

    @Temporal({ key: "e", ttl: MINUTE })
    promiseWithoutAsync(): Promise<number> {
      return Promise.resolve(1);
    }
  }

  class Refused {
    // @ts-expect-error a temporal cache needs a method that returns a promise
    @Temporal({ key: "f", ttl: MINUTE })
    syncTemporal() {
      return 1;
    }

    // @ts-expect-error a persistent cache needs a method that returns a promise
    @Persistent({ key: "g" })
    syncPersistent() {
      return 1;
    }

    // @ts-expect-error a bust needs a method that returns a promise
    @Bust({ key: "a" })
    syncBust() {
      return 1;
    }

    // @ts-expect-error a persistent cache holds one value: no parameters
    @Persistent({ key: "h" })
    async persistentWithParameter(id: number) {
      return id;
    }

    // @ts-expect-error ttl is required when temporal() was given no default
    @Temporal({ key: "i" })
    async temporalWithoutTtl() {
      return 1;
    }

    // @ts-expect-error refreshIntervalSec is the 1.x name
    @Persistent({ key: "j", refreshIntervalSec: 60 })
    async persistentInSeconds() {
      return 1;
    }

    // @ts-expect-error kind belongs to the deprecated form
    @Temporal({ key: "k", ttl: MINUTE, kind: "temporal" })
    async temporalWithKind() {
      return 1;
    }
  }

  // The deprecated form keeps 1.x's loose typing.
  class Deprecated {
    @cache({ kind: "temporal", key: "l", ttl: MINUTE, paramIndex: [0] })
    syncTemporal(id: number) {
      return id;
    }

    @cache({ kind: "temporal", key: "s", ttl: MINUTE })
    async temporalWithParameter(id: number) {
      return id;
    }

    @cache({ kind: "persistent", key: "m", refreshIntervalSec: 60 })
    async persistent() {
      return 1;
    }

    @cache({ kind: "bust", key: "l", addition: [{ key: "m" }] })
    async bust() {}

    // @ts-expect-error ttl was required for temporal in 1.x as well
    @cache({ kind: "temporal", key: "n" })
    async temporalWithoutTtl() {
      return 1;
    }
  }

  // A 1.x storage, with `has`, is still a storage.
  const oldStorage: ICacheStorage = {
    get: (_key: string) => undefined,
    set: (_key: string, _value: unknown, _ttl?: number) => {},
    delete: (_key: string) => true,
    has: (_key: string) => false,
  } as ICacheStorage & { has(key: string): boolean };
  Cache({ storage: oldStorage });
  Cache({});
  Cache();

  const temporalOptions: TemporalOptions = { key: "o", ttl: MINUTE };
  const persistentOptions: PersistentOptions = { key: "p" };
  const bustOptions: BustOptions = { key: "o" };

  // What an application's own declarations name when it exports its decorators.
  const factory: CacheFactory = cache;
  const temporalDefaults: TemporalDefaults = { ttl: MINUTE };
  const persistentDefaults: PersistentDefaults = { required: true };
  const bustTarget: BustTarget = { key: "o" };
  const temporal: TemporalDecorator = Temporal;
  const temporalLegacy: (options: TemporalOptions) => AsyncMethodDecorator = Temporal;
  const persistent: (options: PersistentOptions) => NoArgsAsyncMethodDecorator = Persistent;

  return {
    Allowed,
    Refused,
    Deprecated,
    temporalOptions,
    persistentOptions,
    bustOptions,
    factory,
    temporalDefaults,
    persistentDefaults,
    bustTarget,
    temporal,
    temporalLegacy,
    persistent,
  };
};

it("type constraints hold (checked by the compiler when this file is loaded)", () => {});
