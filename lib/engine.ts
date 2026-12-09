import { randomUUID } from "node:crypto";
import { FailureLog } from "./logger";
import { entryKey, tokenKey } from "./serialize";
import { ICacheStorage } from "./types";

/** What is stored for an entry: the result and the generation it belongs to. */
interface Envelope {
  v: unknown;
  g: string;
}

/** A read of one entry that is still under way. Concurrent callers share it. */
interface Flight {
  promise: Promise<unknown>;
}

const isHit = (entry: unknown, token: unknown): entry is Envelope =>
  typeof token === "string" &&
  typeof entry === "object" &&
  entry !== null &&
  (entry as Envelope).g === token;

/**
 * Everything stateful about caching on one storage: reading and storing
 * entries, generation tokens and the computations in flight.
 */
export class CacheEngine {
  private static readonly engines = new WeakMap<ICacheStorage, CacheEngine>();

  /** One engine per storage object, however many decorators are built on it. */
  static for(storage: ICacheStorage): CacheEngine {
    let engine = CacheEngine.engines.get(storage);
    if (!engine) {
      engine = new CacheEngine(storage);
      CacheEngine.engines.set(storage, engine);
    }
    return engine;
  }

  private readonly log = new FailureLog();
  /** key -> argument text -> flight */
  private readonly flights = new Map<string, Map<string, Flight>>();
  private readonly tokenCreations = new Map<string, Promise<string>>();

  private constructor(private readonly storage: ICacheStorage) {}

  // Storage calls go through async functions so that a storage which throws
  // is handled the same way as one which returns a rejected promise.
  private async get(key: string): Promise<unknown> {
    return this.storage.get(key);
  }

  private async set(key: string, value: unknown, ttl?: number): Promise<void> {
    await this.storage.set(key, value, ttl);
  }

  private async delete(key: string): Promise<void> {
    await this.storage.delete(key);
  }

  /**
   * Returns the entry, computing and storing it when it is not stored.
   * Concurrent calls for the same entry share one execution.
   */
  read<T>(
    key: string,
    argsText: string,
    ttl: number | undefined,
    compute: () => T | Promise<T>
  ): Promise<T> {
    const flying = this.flights.get(key)?.get(argsText);
    if (flying) return flying.promise as Promise<T>;

    const flight: Flight = { promise: undefined as unknown as Promise<unknown> };
    flight.promise = this.lookup(key, argsText, ttl, compute, flight).finally(() =>
      this.land(key, argsText, flight)
    );

    let ofKey = this.flights.get(key);
    if (!ofKey) this.flights.set(key, (ofKey = new Map()));
    ofKey.set(argsText, flight);

    return flight.promise as Promise<T>;
  }

  private async lookup(
    key: string,
    argsText: string,
    ttl: number | undefined,
    compute: () => unknown,
    flight: Flight
  ): Promise<unknown> {
    let token: unknown;
    let entry: unknown;
    try {
      [token, entry] = await Promise.all([
        this.get(tokenKey(key)),
        this.get(entryKey(key, argsText)),
      ]);
    } catch (cause) {
      this.log.report("read", key, cause);
      return compute();
    }

    if (isHit(entry, token)) return entry.v;

    if (typeof token !== "string") {
      // The token has to exist before computing: a result is stored with the
      // token read before it was computed, so a bust in between makes it a miss.
      try {
        token = await this.createToken(key);
      } catch (cause) {
        this.log.report("store", key, cause);
        return compute();
      }
    }

    const result = await compute();

    if (this.isFlying(key, argsText, flight)) {
      const envelope: Envelope = { v: result, g: token as string };
      this.set(entryKey(key, argsText), envelope, ttl).catch((cause) =>
        this.log.report("store", key, cause)
      );
    }

    return result;
  }

  /**
   * Discards one entry, or every entry of the key. Never rejects: a failed
   * bust is logged, because the write it follows has already happened.
   */
  async bust(target: { key: string; all: boolean; argsText: string }): Promise<void> {
    const { key, all, argsText } = target;
    try {
      if (all) {
        // Callers from now on must not join a computation that began before
        // the write finished, and such a computation must not be stored.
        this.flights.delete(key);
        await this.set(tokenKey(key), randomUUID());
      } else {
        this.flights.get(key)?.delete(argsText);
        await this.delete(entryKey(key, argsText));
      }
    } catch (cause) {
      this.log.report("bust", key, cause);
    }
  }

  private createToken(key: string): Promise<string> {
    let creation = this.tokenCreations.get(key);
    if (!creation) {
      const token = randomUUID();
      creation = this.set(tokenKey(key), token)
        .then(() => token)
        .finally(() => this.tokenCreations.delete(key));
      this.tokenCreations.set(key, creation);
    }
    return creation;
  }

  private isFlying(key: string, argsText: string, flight: Flight): boolean {
    return this.flights.get(key)?.get(argsText) === flight;
  }

  private land(key: string, argsText: string, flight: Flight): void {
    if (!this.isFlying(key, argsText, flight)) return;
    this.flights.get(key)!.delete(argsText);
  }
}
