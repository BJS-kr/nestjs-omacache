import type { Identity, Key } from "./key";

// The options of the deprecated `cache({ kind, ... })` form, as in 1.x.
type CacheOptionSchema = {
  temporal: { ttl: number; paramIndex?: number[] };
  persistent: {
    refreshIntervalSec?: number;
  };
  bust: {
    paramIndex?: number[];
    bustAllChildren?: boolean;
    addition?: Omit<CacheOptions<"bust">, "addition" | "kind">[];
  };
};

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

/**
 * How long, in milliseconds, callers of an entry share one computation of it.
 * A computation that runs longer is no longer joined: the next caller
 * computes again, and callers already waiting keep waiting. 30 seconds when
 * left out; `Infinity` shares for as long as the computation runs.
 */
export type DeadlineOption = { deadline?: number };

export type TemporalDefaults = { ttl?: number } & DeadlineOption;

/** Required unless the defaults of `temporal()` provide it. */
type TtlOption<D extends TemporalDefaults> = D extends { ttl: number }
  ? { ttl?: number }
  : { ttl: number };

/** `ttl` may be left out exactly when the defaults of `temporal()` provide it. */
export type TemporalOptions<D extends TemporalDefaults = {}> = {
  key: string;
  /** Positions of the arguments that tell one entry from another. */
  paramIndex?: number[];
} & TtlOption<D> &
  DeadlineOption;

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

export type PersistentDefaults = { required?: boolean } & DeadlineOption;

export type PersistentOptions = {
  /** A declared key must have no identity: a persistent cache holds one value. */
  key: string | Key<[]>;
  /** Milliseconds between refreshes. Without it the value is only replaced by a bust. */
  refreshInterval?: number;
  /** With `CacheModule`: the application does not start unless the key is filled. */
  required?: boolean;
  /** 1.x name. Use `refreshInterval`, in milliseconds. */
  refreshIntervalSec?: never;
} & DeadlineOption;

/** A persistent cache holds one value, so the method it wraps takes no parameters. */
export type NoArgsAsyncMethodDecorator = <T extends () => Promise<any>>(
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<T>
) => void;

/**
 * What a decorator is checked against when it does not fit the method: an
 * object with one property, named after the mismatch, that no descriptor has.
 */
type Mismatch<Message extends string> = { [M in Message]: never };

type AsyncMethod = (...args: any[]) => Promise<any>;

/**
 * A decorator on a declared key without `by`: the method's parameters are
 * the identity, each assignable to it both ways.
 */
export type DecoratorByParameters<I extends Identity> = <T extends AsyncMethod>(
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<T> &
    ([Parameters<T>] extends [[...I]]
      ? [[...I]] extends [Parameters<T>]
        ? unknown
        : Mismatch<"the method's parameters are not the identity of the key: add `by`">
      : Mismatch<"the method's parameters are not the identity of the key: add `by`">)
) => void;

/**
 * A decorator on a declared key with `by`: `by` must accept the method's
 * arguments. Compared as tuples rather than as functions, so that it holds
 * without `strictFunctionTypes` as well.
 */
export type DecoratorByArguments<A extends unknown[]> = <T extends AsyncMethod>(
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<T> &
    ([Parameters<T>] extends [[...A, ...unknown[]]]
      ? unknown
      : Mismatch<"`by` cannot take the method's arguments">)
) => void;

/** A decorator refused on every method, with `Message` saying why. */
type MismatchedDecorator<Message extends string> = <T extends AsyncMethod>(
  target: object,
  propertyKey: string | symbol,
  descriptor: TypedPropertyDescriptor<T> & Mismatch<Message>
) => void;

/**
 * What a decorator on a declared key with `by` is: `DecoratorByArguments<A>`
 * when `R`, what `by` returns, is the identity `I` (same element types, same
 * length, `readonly` or not), a decorator refused on every method otherwise.
 * `R` is inferred apart from `I`, so that it cannot widen the identity.
 */
export type DecoratorByReturn<
  I extends Identity,
  R extends Identity,
  A extends unknown[],
> = [R] extends [readonly [...I]]
  ? number extends R["length"]
    ? MismatchedDecorator<"`by` does not return the identity of the key">
    : [R["length"]] extends [I["length"]]
      ? DecoratorByArguments<A>
      : MismatchedDecorator<"`by` does not return the identity of the key">
  : MismatchedDecorator<"`by` does not return the identity of the key">;

/** The decorator `temporal()` returns. */
export interface TemporalDecorator<D extends TemporalDefaults = {}> {
  // `R extends Identity | []`: the `| []` keeps an array literal that `by` returns a tuple.
  /** A declared key, identified by what `by` returns from the method's arguments. */
  <I extends Identity, A extends unknown[], R extends Identity | []>(
    options: { key: Key<I>; by: (...args: A) => R } & TtlOption<D> & DeadlineOption
  ): DecoratorByReturn<I, R, A>;
  /** A declared key, identified by the method's arguments. */
  <I extends Identity>(
    options: { key: Key<I> } & TtlOption<D> & DeadlineOption
  ): DecoratorByParameters<I>;
  /** A string key: entries selected by `paramIndex` from the arguments, one entry without it. */
  (options: TemporalOptions<D>): AsyncMethodDecorator;
}

/** The decorator `persistent()` returns. */
export type PersistentDecorator = (options: PersistentOptions) => NoArgsAsyncMethodDecorator;

/** The decorator `bust()` returns. */
export interface BustDecorator {
  // `by` comes first: TypeScript keeps the type an annotated `by` returns
  // from the first overload it is checked against. `R extends Identity | []`:
  // the `| []` keeps an array literal that `by` returns a tuple.
  /** Busts the entry of a declared key that `by` returns from the method's arguments. */
  <I extends Identity, A extends unknown[], R extends Identity | []>(options: {
    key: Key<I>;
    by: (...args: A) => R;
  }): DecoratorByReturn<I, R, A>;
  /** Busts every entry of a declared key. */
  <I extends Identity>(options: { key: Key<I>; all: true }): AsyncMethodDecorator;
  /** Busts the entry of a declared key that the method's arguments identify. */
  <I extends Identity>(options: { key: Key<I> }): DecoratorByParameters<I>;
  (options: BustOptions): AsyncMethodDecorator;
}
