import { CacheEngine } from "./engine";
import { serializeValues } from "./serialize";

/** What tells one entry of a key from another: a tuple of fixed length. */
export type Identity = readonly unknown[];

/** What a name is checked against when the identity cannot be declared. */
export interface RefusedIdentity {
  "an identity is a tuple of fixed length, without optional or rest elements": never;
}

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;

/**
 * `string` when `I` is a tuple of fixed length, `RefusedIdentity` otherwise:
 * a rest element or an array makes the length `number`, an optional element
 * makes it a union.
 */
export type KeyName<I extends Identity> = number extends I["length"]
  ? RefusedIdentity
  : true extends IsUnion<I["length"]>
    ? RefusedIdentity
    : string;

/** A key declared with `cache.key()`, on the storage of that cache. */
export interface Key<I extends Identity = []> {
  readonly name: string;
  /**
   * Busts the entry identified by `identity`; on a persistent key, busts the
   * value and starts its refill. Never rejects because the storage failed:
   * the failure is logged. Rejects with a `TypeError` when a value cannot be
   * identified.
   */
  bust(...identity: I): Promise<void>;
  /** Busts every entry of the key, like `bust` otherwise. */
  bustAll(): Promise<void>;
}

// Kept out of the key itself so that the engine is not part of its type.
const engines = new WeakMap<Key<Identity>, CacheEngine>();

/** Declares `name` on the engine and returns the key. */
export const createKey = <I extends Identity>(name: string, engine: CacheEngine): Key<I> => {
  engine.declareKey(name);

  const key: Key<I> = {
    name,
    bust: async (...identity) => {
      const argsText = serializeValues(name, identity, (position) => `argument ${position}`);
      await engine.bust({ key: name, all: false, argsText });
    },
    bustAll: () => engine.bust({ key: name, all: true, argsText: "" }),
  };
  engines.set(key, engine);
  return key;
};

/** The engine a key was declared on; `undefined` for anything else. */
export const engineOf = (key: Key<Identity>): CacheEngine | undefined => engines.get(key);
