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
