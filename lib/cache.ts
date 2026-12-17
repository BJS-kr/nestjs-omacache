import "reflect-metadata";
import { CACHE } from "./constants";
import { DefaultStorage } from "./default.storage";
import { CacheEngine } from "./engine";
import { createKey, Identity, Key, KeyName } from "./key";
import { serializeArgs } from "./serialize";
import {
  AsyncMethodDecorator,
  BustOptions,
  CacheKind,
  CacheOptions,
  ICacheStorage,
  NoArgsAsyncMethodDecorator,
  PersistentDefaults,
  PersistentOptions,
  TemporalDefaults,
  TemporalOptions,
} from "./types";

/** Left on every wrapped method so that `CacheModule` can find it. */
export interface CacheMetadata {
  kind: "temporal" | "persistent" | "bust";
  key: string;
  engine: CacheEngine;
}

type Method = (this: unknown, ...args: any[]) => unknown;

/**
 * Replaces the method on the descriptor with `build(original)`. Metadata that
 * other decorators already put on the original is carried over, so the order
 * of decorators on a method does not matter.
 */
const wrap = (
  descriptor: PropertyDescriptor,
  metadata: CacheMetadata,
  build: (original: Method) => Method
): PropertyDescriptor => {
  const original: Method = descriptor.value;
  const wrapper = build(original);

  for (const metadataKey of Reflect.getMetadataKeys(original)) {
    Reflect.defineMetadata(metadataKey, Reflect.getMetadata(metadataKey, original), wrapper);
  }
  Object.defineProperty(wrapper, "name", { value: original.name, configurable: true });
  Reflect.defineMetadata(CACHE, metadata, wrapper);

  descriptor.value = wrapper;
  return descriptor;
};

const isUsableTtl = (ttl: unknown): ttl is number =>
  typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0;

/** Above this a Node timer fires every millisecond instead. */
const LONGEST_TIMER = 2 ** 31 - 1;

const ownerOf = (target: object, propertyKey: string | symbol): string => {
  const owner = typeof target === "function" ? target : target.constructor;
  return `${owner.name}.${String(propertyKey)}`;
};

export interface CacheBuilders {
  /**
   * Builds the decorator for temporal caches: entries are kept for `ttl`
   * milliseconds. `defaults.ttl` applies to every decorator that does not
   * give its own.
   */
  temporal<D extends TemporalDefaults = {}>(
    defaults?: D
  ): (options: TemporalOptions<D>) => AsyncMethodDecorator;

  /**
   * Builds the decorator for persistent caches: one value per key, kept until
   * it is refreshed or busted. `defaults.required` applies to every decorator
   * that does not give its own.
   */
  persistent(
    defaults?: PersistentDefaults
  ): (options: PersistentOptions) => NoArgsAsyncMethodDecorator;

  /**
   * Builds the decorator for methods that change the data behind a cache.
   * The entries are busted after the method has finished, whether it
   * returned or threw, and the bust is complete when the call returns.
   */
  bust(): (options: BustOptions) => AsyncMethodDecorator;

  /**
   * Declares a key on this cache's storage. `I` is its identity, what tells
   * one entry from another: a tuple of fixed length, `[]` for a key with one
   * entry. A value that may be absent is written `T | undefined`. A name can
   * be declared once per storage, whichever `Cache()` declares it.
   */
  key<I extends Identity = []>(name: KeyName<I>): Key<I>;
}

export interface CacheFactory extends CacheBuilders {
  /**
   * The 1.x form, with the kind among the options.
   *
   * @deprecated Build a decorator per kind instead: `cache.temporal()`,
   * `cache.persistent()`, `cache.bust()`. This form is removed in 3.0.
   */
  <Kind extends CacheKind>(
    options: CacheOptions<Kind>
  ): (target: any, propertyKey: string, descriptor: PropertyDescriptor) => PropertyDescriptor;
}

type LooseDecorator = (
  target: object,
  propertyKey: string | symbol,
  descriptor: PropertyDescriptor
) => void;

/**
 * Creates the cache decorators for one storage. Without a storage, an
 * in-memory `DefaultStorage` is used.
 */
export const Cache = (config?: { storage?: ICacheStorage }): CacheFactory => {
  const engine = CacheEngine.for(config?.storage ?? new DefaultStorage());

  const builders: CacheBuilders = {
    temporal: (defaults) => (options) => {
      const { key, paramIndex } = options;
      const ttl = options.ttl ?? defaults?.ttl;
      if (!isUsableTtl(ttl)) {
        throw new Error(
          `Temporal cache "${key}" needs a ttl: a positive number of milliseconds, given on the decorator or as a default of temporal().`
        );
      }

      return (_target, _propertyKey, descriptor) => {
        wrap(descriptor, { kind: "temporal", key, engine }, (original) =>
          async function (this: unknown, ...args: unknown[]) {
            const argsText = serializeArgs(key, args, paramIndex);
            return engine.read(key, argsText, ttl, () => original.apply(this, args));
          }
        );
      };
    },

    persistent: (defaults) => (options) => {
      const { key, refreshInterval } = options;
      const required = options.required ?? defaults?.required ?? false;
      if (
        refreshInterval !== undefined &&
        !(isUsableTtl(refreshInterval) && refreshInterval <= LONGEST_TIMER)
      ) {
        throw new Error(
          `Persistent cache "${key}" has an unusable refreshInterval: it must be a positive number of milliseconds, at most ${LONGEST_TIMER} (about 24 days).`
        );
      }

      return (target, propertyKey, descriptor) => {
        wrap(descriptor, { kind: "persistent", key, engine }, (original) => {
          engine.declarePersistent({
            key,
            required,
            refreshInterval,
            owner: ownerOf(target, propertyKey),
            original: original as () => Promise<unknown>,
          });

          return async function (this: unknown, ...args: unknown[]) {
            if (args.length) throw new Error("arguments are not supported for persistent cache");
            return engine.readPersistent(key, this as object);
          };
        });
      };
    },

    bust: () => (options) => {
      const targets = [options, ...(options.addition ?? [])];

      return (_target, _propertyKey, descriptor) => {
        wrap(descriptor, { kind: "bust", key: options.key, engine }, (original) =>
          async function (this: unknown, ...args: unknown[]) {
            // Before the original runs: an argument that cannot be identified
            // must not surface after the write has happened.
            const busts = targets.map(({ key, paramIndex, bustAllChildren }) => ({
              key,
              all: !!bustAllChildren,
              argsText: bustAllChildren ? "" : serializeArgs(key, args, paramIndex),
            }));

            try {
              return await original.apply(this, args);
            } finally {
              await Promise.all(busts.map((bust) => engine.bust(bust)));
            }
          }
        );
      };
    },

    key: <I extends Identity = []>(name: KeyName<I>) => createKey<I>(name as string, engine),
  };

  const byKind = (options: CacheOptions<CacheKind>): LooseDecorator => {
    switch (options.kind) {
      case "temporal": {
        const { key, ttl, paramIndex } = options as CacheOptions<"temporal">;
        return builders.temporal()({ key, ttl, paramIndex }) as LooseDecorator;
      }
      case "persistent": {
        const { key, refreshIntervalSec } = options as CacheOptions<"persistent">;
        // 1.x did not refresh when the interval was 0 or left out
        const refreshInterval = refreshIntervalSec ? refreshIntervalSec * 1000 : undefined;
        return builders.persistent()({ key, refreshInterval }) as LooseDecorator;
      }
      case "bust": {
        const { key, paramIndex, bustAllChildren, addition } = options as CacheOptions<"bust">;
        return builders.bust()({ key, paramIndex, bustAllChildren, addition }) as LooseDecorator;
      }
      default:
        throw new Error(
          `Unknown cache kind "${String((options as { kind: unknown }).kind)}" for key "${options.key}".`
        );
    }
  };

  const deprecated = <Kind extends CacheKind>(options: CacheOptions<Kind>) => {
    const decorate = byKind(options);
    return (target: any, propertyKey: string, descriptor: PropertyDescriptor) => {
      decorate(target, propertyKey, descriptor);
      return descriptor;
    };
  };

  return Object.assign(deprecated, builders);
};
