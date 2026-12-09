type CacheOptionSchema = {
  temporal: { ttl: number; paramIndex?: number[] };
  persistent: {
    refreshIntervalSec?: number;
  };
  bust: {
    paramIndex?: number[];
    bustAllChildren?: boolean;
    addition?: Omit<CacheOptions<"bust">, "additon" | "kind">[];
  };
};

export const enum INTERNAL_KIND {
  PERSISTENT = 0,
  TEMPORAL = 1,
  BUST = 2,
}
export type CacheKind = "persistent" | "temporal" | "bust";
export type CacheOptions<Kind extends CacheKind> = CacheOptionSchema[Kind] & {
  key: string;
  kind: Kind;
};
/**
 * What a storage has to do. Each method may return a promise.
 *
 * - `get` returns what was stored, or `null` / `undefined` when nothing is.
 * - `ttl` is in milliseconds; without it the value does not expire.
 * - Every call must settle. Bounding a call that gets no answer (command
 *   timeout, no offline queue) is the storage's job.
 */
export interface ICacheStorage {
  get(key: string): unknown;
  set(key: string, value: unknown, ttl?: number): unknown;
  delete(key: string): unknown;
}

export type TemporalDefaults = { ttl?: number };

/** `ttl` may be left out exactly when the defaults of `temporal()` provide it. */
export type TemporalOptions<D extends TemporalDefaults = {}> = {
  key: string;
  /** Positions of the arguments that tell one entry from another. */
  paramIndex?: number[];
} & (D extends { ttl: number } ? { ttl?: number } : { ttl: number });

/** A cached method always returns a promise, so the method it wraps must too. */
export type AsyncMethodDecorator = <T extends (...args: any[]) => Promise<any>>(
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<T>
) => void;

export type BustTarget = {
  key: string;
  /** Positions of the arguments that identify the entry to bust. */
  paramIndex?: number[];
  /** Bust every entry of the key instead of one. */
  bustAllChildren?: boolean;
};

export type BustOptions = BustTarget & {
  /** Other keys to bust in the same call, each by its own arguments. */
  addition?: BustTarget[];
};

export type PersistentDefaults = { required?: boolean };

export type PersistentOptions = {
  key: string;
  /** Milliseconds between refreshes. Without it the value is only replaced by a bust. */
  refreshInterval?: number;
  /** With `CacheModule`: the application does not start unless the key is filled. */
  required?: boolean;
  /** 1.x name. Use `refreshInterval`, in milliseconds. */
  refreshIntervalSec?: never;
};

/** A persistent cache holds one value, so the method it wraps takes no parameters. */
export type NoArgsAsyncMethodDecorator = <T extends () => Promise<any>>(
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<T>
) => void;
