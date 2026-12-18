import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

/** Milliseconds on a clock that does not jump with the system time. */
const now = () => performance.now();
import { FailureLog } from "./logger";
import { entryKey, tokenKey } from "./serialize";
import { ProvidedStorage } from "./provided.storage";
import { ICacheStorage } from "./types";

/** Above this a Node timer fires every millisecond instead. */
export const LONGEST_TIMER = 2 ** 31 - 1;

/** What is stored for an entry: the result and the generation it belongs to. */
interface Envelope {
  v: unknown;
  g: string;
}

/** The deadline when a decorator does not give one: 30 seconds. */
export const DEFAULT_DEADLINE = 30_000;

/** A computation under way and when it began. */
interface Running {
  promise: Promise<unknown>;
  startedAt: number;
}

/** A read of one entry that is still under way. Concurrent callers share it. */
interface Flight {
  promise: Promise<unknown>;
  startedAt: number;
  /** Past this many milliseconds after `startedAt` the flight is not joined. */
  deadline: number;
}

/** A key that holds one value, filled by the engine rather than by its readers. */
interface Persistent {
  key: string;
  required: boolean;
  refreshInterval?: number;
  /** `Class.method`, for messages. */
  owner: string;
  original: () => Promise<unknown>;
  deadline: number;
  instance?: object;
  timer?: NodeJS.Timeout;
  /** The latest fill, while it runs. Readers that miss wait for it. */
  filling?: Running;
  warned: boolean;
}

export interface PersistentDeclaration {
  key: string;
  required: boolean;
  refreshInterval?: number;
  owner: string;
  original: () => Promise<unknown>;
  deadline: number;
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

  /** How many `CacheModule`s are alive in this process. Kept by the module. */
  static activeModules = 0;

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
  private readonly persistents = new Map<string, Persistent>();
  private readonly declaredKeys = new Set<string>();

  private constructor(private readonly storage: ICacheStorage) {}

  /** The name of the storage `CacheModule` provides to this engine, if it is one. */
  get providedName(): string | undefined {
    return this.storage instanceof ProvidedStorage ? this.storage.name : undefined;
  }

  /**
   * Whether calls on `key` skip the cache: its storage is provided by
   * `CacheModule` and is not plugged in, or is turned off. Not plugged in is
   * logged, so a missing `forRootAsync` does not go unnoticed.
   */
  private passesThrough(
    key: string,
    log: "notProvided" | "notProvidedBust" | false = "notProvided"
  ): boolean {
    if (!(this.storage instanceof ProvidedStorage)) return false;
    const { state, name } = this.storage;
    if (state === "on") return false;
    if (state === "unplugged" && log) this.log.report(log, key, undefined, name);
    return true;
  }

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
    deadline: number,
    compute: () => T | Promise<T>,
    pending?: () => Running | undefined
  ): Promise<T> {
    if (this.passesThrough(key)) return (async () => compute())();

    const flying = this.flights.get(key)?.get(argsText);
    if (flying) {
      if (now() - flying.startedAt <= flying.deadline) return flying.promise as Promise<T>;
      // Hung past its deadline: no longer joined, and not stored when it ends.
      this.flights.get(key)!.delete(argsText);
      this.log.report("deadline", key);
    }

    const flight: Flight = {
      promise: undefined as unknown as Promise<unknown>,
      startedAt: now(),
      deadline,
    };
    flight.promise = this.lookup(key, argsText, ttl, compute, flight, pending).finally(() =>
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
    flight: Flight,
    pending?: () => Running | undefined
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

    // Someone else is already computing this entry and stores it under the
    // token they read. Its result is handed on but not stored again: stored
    // under the token read here, it could outlive a bust it predates.
    const underWay = pending?.();
    if (underWay) {
      // Joining this flight is waiting on that computation: it ages from when that began.
      flight.startedAt = Math.min(flight.startedAt, underWay.startedAt);
      try {
        return await underWay.promise;
      } catch {
        // reported by whoever started it; this call computes for itself
      }
    }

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
    if (this.passesThrough(key, "notProvidedBust")) return;
    const persistent = this.persistents.get(key);
    try {
      if (all || persistent) {
        // Callers from now on must not join a computation that began before
        // the write finished, and such a computation must not be stored.
        this.flights.delete(key);
        await this.set(tokenKey(key), randomUUID());
      } else {
        this.flights.get(key)?.delete(argsText);
        await this.delete(entryKey(key, argsText));
      }
    } catch (cause) {
      this.log.report(persistent ? "bustPersistent" : "bust", key, cause);
    }

    // Not waited for: the write is done, and readers wait for the refill
    // themselves. Tried even when the bust failed, since a refill that
    // succeeds replaces the stale value.
    if (persistent?.instance) void this.fillLogged(key, "refillAfterBust");
  }

  /** Registers a persistent key. A key can be declared once per storage. */
  declarePersistent(declaration: PersistentDeclaration): void {
    const declared = this.persistents.get(declaration.key);
    if (declared) {
      throw new Error(
        `Persistent cache key "${declaration.key}" is already declared by ${declared.owner}. ${declaration.owner} cannot declare it again on the same storage.`
      );
    }
    this.persistents.set(declaration.key, { ...declaration, warned: false });
  }

  /** Registers a declared key. A name can be declared once per storage. */
  declareKey(name: string): void {
    if (this.declaredKeys.has(name)) {
      throw new Error(`Key "${name}" is already declared on this storage.`);
    }
    this.declaredKeys.add(name);
  }

  persistent(key: string): { required: boolean; owner: string; bound: boolean } | undefined {
    const persistent = this.persistents.get(key);
    return (
      persistent && {
        required: persistent.required,
        owner: persistent.owner,
        bound: persistent.instance !== undefined,
      }
    );
  }

  /** Sets the instance fills run on and (re)starts the refresh timer. */
  bind(key: string, instance: object): void {
    const persistent = this.persistents.get(key);
    if (!persistent) return;

    persistent.instance = instance;

    clearInterval(persistent.timer);
    persistent.timer = undefined;
    if (persistent.refreshInterval !== undefined) {
      persistent.timer = setInterval(() => {
        // a fill that takes longer than the interval is not piled upon,
        // unless it has hung past its deadline
        if (!this.liveFill(persistent)) void this.fillLogged(key, "refresh");
      }, persistent.refreshInterval);
      persistent.timer.unref();
    }
  }

  /**
   * Reads a persistent key for a caller. Without `CacheModule` nothing has
   * bound an instance yet, so the first caller becomes the instance.
   */
  readPersistent<T>(key: string, caller: object): Promise<T> {
    const persistent = this.persistents.get(key)!;

    if (!persistent.instance) this.bind(key, caller);
    if (persistent.required && CacheEngine.activeModules === 0 && !persistent.warned) {
      persistent.warned = true;
      this.log.report("requiredWithoutModule", key);
    }

    return this.read(
      key,
      "",
      undefined,
      persistent.deadline,
      () => persistent.original.call(caller),
      () => this.liveFill(persistent)
    ) as Promise<T>;
  }

  /**
   * Computes the value on the bound instance and stores it. Always computes.
   * Rejects when the method or any storage call fails.
   */
  fill(key: string): Promise<unknown> {
    const persistent = this.persistents.get(key);
    if (!persistent) {
      return Promise.reject(new Error(`No persistent cache is declared for key "${key}".`));
    }
    // Nothing to fill: readers call the original themselves.
    if (this.passesThrough(key, false)) return Promise.resolve(undefined);

    const filling: Running = { promise: undefined as unknown as Promise<unknown>, startedAt: now() };
    // An older fill that ends later must not overwrite a newer one's value,
    // nor hide the newer one from readers.
    const isLatest = () => persistent.filling === filling;
    filling.promise = this.runFill(persistent, isLatest);
    persistent.filling = filling;
    const done = () => {
      if (isLatest()) persistent.filling = undefined;
    };
    filling.promise.then(done, done);
    return filling.promise;
  }

  /**
   * `fill`, rejecting when the method has not finished within the key's
   * deadline. For startup, which must not hang on it.
   */
  fillWithinDeadline(key: string): Promise<unknown> {
    const filled = this.fill(key);
    const deadline = this.persistents.get(key)?.deadline ?? Infinity;
    if (deadline === Infinity) return filled;

    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`It did not finish within its deadline of ${deadline}ms.`)),
        deadline
      );
    });
    return Promise.race([filled, late]).finally(() => clearTimeout(timer));
  }

  /** The fill under way, unless it has run past its deadline. */
  private liveFill(persistent: Persistent): Running | undefined {
    const { filling } = persistent;
    if (!filling) return undefined;
    if (now() - filling.startedAt <= persistent.deadline) return filling;
    // Abandoned: it no longer stores what it returns, if it ever does.
    persistent.filling = undefined;
    this.log.report("deadline", persistent.key);
    return undefined;
  }

  /** `fill`, with a failure logged instead of thrown. */
  async fillLogged(
    key: string,
    kind: "fillAtStartup" | "refresh" | "refillAfterBust"
  ): Promise<void> {
    try {
      await this.fill(key);
    } catch (cause) {
      this.log.report(kind, key, cause);
    }
  }

  /** Stops every refresh timer and lets go of the bound instances. */
  release(): void {
    for (const persistent of this.persistents.values()) {
      clearInterval(persistent.timer);
      persistent.timer = undefined;
      persistent.instance = undefined;
    }
  }

  private async runFill(persistent: Persistent, isLatest: () => boolean): Promise<unknown> {
    const { key, instance } = persistent;
    if (!instance) throw new Error(`Key "${key}" has no instance to be filled from yet.`);

    // Stored with the token read before computing, like any entry: a bust
    // during the computation makes the result a miss instead of a stale hit.
    let token = await this.get(tokenKey(key));
    if (typeof token !== "string") token = await this.createToken(key);

    const value = await persistent.original.call(instance);
    if (isLatest()) {
      const envelope: Envelope = { v: value, g: token as string };
      await this.set(entryKey(key, ""), envelope);
    }
    return value;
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
