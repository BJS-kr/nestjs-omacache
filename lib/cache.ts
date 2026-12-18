import "reflect-metadata";
import { CACHE } from "./constants";
import { DefaultStorage } from "./default.storage";
import { providedStorage } from "./provided.storage";
import { CacheEngine, DEFAULT_DEADLINE, LONGEST_TIMER } from "./engine";
import { createKey, engineOf, Identity, Key, KeyName } from "./key";
import { serializeArgs, serializeValues } from "./serialize";
import {
  BustDecorator,
  CacheKind,
  CacheOptions,
  ICacheStorage,
  PersistentDecorator,
  PersistentDefaults,
  TemporalDecorator,
  TemporalDefaults,
} from "./types";

/** Left on every wrapped method so that `CacheModule` can find it. */
export interface CacheMetadata {
  kind: "temporal" | "persistent" | "bust";
  key: string;
  engine: CacheEngine;
}

type Method = (this: unknown, ...args: any[]) => unknown;

/** On every wrapper: the method as written, under any number of wrappers. */
const SOURCE = Symbol("omacache:source");

/** The method as written, before any of this library's wrappers. */
const sourceOf = (method: Method): Method => Reflect.getMetadata(SOURCE, method) ?? method;

/**
 * Whether the method's parameter list, as the runtime prints it, has a rest
 * parameter. A false positive only refuses a decorator that `by` would fix.
 */
const hasRestParameter = (method: Method): boolean => {
  const text = Function.prototype.toString.call(method);
  const open = text.indexOf("(");
  const close = text.indexOf(")", open);
  return open >= 0 && close > open && text.slice(open + 1, close).includes("...");
};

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
  Reflect.defineMetadata(SOURCE, sourceOf(original), wrapper);
  Reflect.defineMetadata(CACHE, metadata, wrapper);

  descriptor.value = wrapper;
  return descriptor;
};

const isUsableTtl = (ttl: unknown): ttl is number =>
  typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0;

/** `deadline` from the decorator, else the defaults, else 30 seconds. */
const deadlineOf = (
  key: string,
  options: { deadline?: number },
  defaults?: { deadline?: number }
): number => {
  const deadline = options.deadline ?? defaults?.deadline ?? DEFAULT_DEADLINE;
  if (deadline !== Infinity && !(isUsableTtl(deadline) && deadline <= LONGEST_TIMER)) {
    throw new Error(
      `Cache "${key}" has an unusable deadline: it must be a positive number of milliseconds, at most ${LONGEST_TIMER} (about 24 days), or Infinity.`
    );
  }
  return deadline;
};

/** How an entry is named and told apart, from options of either key form. */
interface EntryOptions {
  key: string | Key<Identity>;
  paramIndex?: number[];
  by?: (...args: any[]) => unknown;
}

/** Turns a call's arguments into the argument text of its entry. */
type ArgsText = (args: unknown[]) => string;

/** Where a decorator is: what `argsText` needs to know about the method. */
interface DecoratedMethod {
  target: object;
  propertyKey: string | symbol;
  method: Method;
}

/**
 * The number of parameters the method declares, from the metadata
 * `emitDecoratorMetadata` leaves; `undefined` without it. Read from the
 * class, not from the function: under another decorator the method is a
 * wrapper whose length says nothing about its parameters.
 */
const parameterCount = (target: object, propertyKey: string | symbol): number | undefined => {
  const types: unknown = Reflect.getMetadata("design:paramtypes", target, propertyKey);
  return Array.isArray(types) ? types.length : undefined;
};

/**
 * The key's name and, for the method being decorated, the function that
 * turns a call's arguments into the argument text of its entry. A declared
 * key must be on `engine`.
 */
const identify = (
  engine: CacheEngine,
  { key, paramIndex, by, all }: EntryOptions & { all?: boolean }
): { name: string; argsText: (decorated: DecoratedMethod) => ArgsText } => {
  if (typeof key === "string") {
    // Only through options whose type was not checked, as with a variable.
    if (by) throw new Error(`\`by\` needs a declared key: key "${key}" is a string.`);
    if (all) {
      throw new Error(
        `\`all\` needs a declared key: key "${key}" is a string. A string key uses bustAllChildren.`
      );
    }
    return { name: key, argsText: () => (args) => serializeArgs(key, args, paramIndex) };
  }

  const { name } = key;
  if (engineOf(key) !== engine) {
    throw new Error(`Key "${name}" was declared on another storage.`);
  }

  if (!by) {
    // The declared parameters only: a framework may pass more arguments than
    // the method declares, such as the context of a microservice handler.
    // Without the metadata, every argument as passed.
    return {
      name,
      argsText: ({ target, propertyKey, method }) => {
        const count = parameterCount(target, propertyKey);
        // The metadata counts a rest parameter as one.
        if (count !== undefined && hasRestParameter(sourceOf(method))) {
          throw new Error(
            `Key "${name}" cannot identify ${ownerOf(target, propertyKey)} by its arguments: it has a rest parameter. Give \`by\`.`
          );
        }
        return (args) => {
          const identity = count === undefined ? args : args.slice(0, count);
          return serializeValues(name, identity, (i) => `argument ${i}`);
        };
      },
    };
  }

  return {
    name,
    argsText: () => (args) => {
      const identity = by(...args);
      if (!Array.isArray(identity)) {
        throw new TypeError(`by of key "${name}" must return an array.`);
      }
      return serializeValues(name, identity, (i) => `element ${i} of what by returned`);
    },
  };
};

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
  temporal<D extends TemporalDefaults = {}>(defaults?: D): TemporalDecorator<D>;

  /**
   * Builds the decorator for persistent caches: one value per key, kept until
   * it is refreshed or busted. `defaults.required` applies to every decorator
   * that does not give its own.
   */
  persistent(defaults?: PersistentDefaults): PersistentDecorator;

  /**
   * Builds the decorator for methods that change the data behind a cache.
   * The entries are busted after the method has finished, whether it
   * returned or threw, and the bust is complete when the call returns.
   */
  bust(): BustDecorator;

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

/** What the builders' decorators take, of every overload. */
type AnyTemporalOptions = EntryOptions & { ttl?: number; deadline?: number };
type AnyBustTarget = EntryOptions & { all?: boolean; bustAllChildren?: boolean };
type AnyBustOptions = AnyBustTarget & { addition?: AnyBustTarget[] };

/**
 * Creates the cache decorators for one storage. Without a storage, an
 * in-memory `DefaultStorage` is used. A name instead of a storage is a
 * storage `CacheModule.forRootAsync` provides: until it does, the decorated
 * methods run without caching.
 */
export const Cache = (config?: { storage?: ICacheStorage | string }): CacheFactory => {
  const storage = config?.storage;
  const engine = CacheEngine.for(
    typeof storage === "string" ? providedStorage(storage) : (storage ?? new DefaultStorage())
  );

  const builders: CacheBuilders = {
    temporal: <D extends TemporalDefaults = {}>(defaults?: D) =>
      ((options: AnyTemporalOptions): LooseDecorator => {
        const { name: key, argsText: argsTextFor } = identify(engine, options);
        const ttl = options.ttl ?? defaults?.ttl;
        if (!isUsableTtl(ttl)) {
          throw new Error(
            `Temporal cache "${key}" needs a ttl: a positive number of milliseconds, given on the decorator or as a default of temporal().`
          );
        }
        const deadline = deadlineOf(key, options, defaults);

        return (target, propertyKey, descriptor) => {
          const argsText = argsTextFor({ target, propertyKey, method: descriptor.value });
          wrap(descriptor, { kind: "temporal", key, engine }, (original) =>
            async function (this: unknown, ...args: unknown[]) {
              return engine.read(key, argsText(args), ttl, deadline, () =>
                original.apply(this, args)
              );
            }
          );
        };
      }) as TemporalDecorator<D>,

    persistent: (defaults) => (options) => {
      const { refreshInterval } = options;
      const { name: key } = identify(engine, options);
      const required = options.required ?? defaults?.required ?? false;
      const deadline = deadlineOf(key, options, defaults);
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
            deadline,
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

    bust: () =>
      ((options: AnyBustOptions): LooseDecorator => {
        const targets = [options, ...(options.addition ?? [])].map((target) => ({
          ...identify(engine, target),
          all: !!(target.all ?? target.bustAllChildren),
        }));

        return (target, propertyKey, descriptor) => {
          const busts = targets.map(({ name, all, argsText }) => ({
            name,
            all,
            // A bust of every entry does not read the arguments.
            argsText: all ? () => "" : argsText({ target, propertyKey, method: descriptor.value }),
          }));
          wrap(descriptor, { kind: "bust", key: busts[0].name, engine }, (original) =>
            async function (this: unknown, ...args: unknown[]) {
              // Before the original runs: an argument that cannot be identified
              // must not surface after the write has happened.
              const entries = busts.map(({ name, all, argsText }) => ({
                key: name,
                all,
                argsText: argsText(args),
              }));

              try {
                return await original.apply(this, args);
              } finally {
                await Promise.all(entries.map((entry) => engine.bust(entry)));
              }
            }
          );
        };
      }) as BustDecorator,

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
