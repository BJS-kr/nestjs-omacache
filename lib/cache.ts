import "reflect-metadata";
import { CACHE } from "./constants";
import { DefaultStorage } from "./default.storage";
import { CacheEngine } from "./engine";
import { serializeArgs } from "./serialize";
import {
  AsyncMethodDecorator,
  BustOptions,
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

export interface CacheFactory {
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
}

/**
 * Creates the cache decorators for one storage. Without a storage, an
 * in-memory `DefaultStorage` is used.
 */
export const Cache = (config?: { storage?: ICacheStorage }): CacheFactory => {
  const engine = CacheEngine.for(config?.storage ?? new DefaultStorage());

  return {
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
  };
};
