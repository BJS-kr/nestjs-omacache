import { ICacheStorage } from "./types";

/**
 * The storage behind a name given to `Cache({ storage: name })`: a stand-in
 * that `CacheModule.forRootAsync` plugs the real storage into. One per name
 * in the process, so every `Cache()` of a name shares it, and with it the
 * engine, the declared keys and the persistent keys.
 */
export class ProvidedStorage implements ICacheStorage {
  /** `undefined`: not provided yet. `null`: caching turned off. */
  private target: ICacheStorage | null | undefined;

  constructor(readonly name: string) {}

  /** Whether calls on this storage reach a real one. */
  get state(): "unplugged" | "off" | "on" {
    if (this.target === undefined) return "unplugged";
    return this.target === null ? "off" : "on";
  }

  /** Plugs the storage in, or turns caching off with `null`. */
  plug(storage: ICacheStorage | null): void {
    this.target = storage;
  }

  /** Back to not provided, unless `storage` is given and is no longer the one plugged. */
  unplug(storage?: ICacheStorage | null): void {
    if (storage === undefined || this.target === storage) this.target = undefined;
  }

  // Only called while plugged: the engine passes through otherwise.
  get(key: string): unknown {
    return this.plugged().get(key);
  }

  set(key: string, value: unknown, ttl?: number): unknown {
    return this.plugged().set(key, value, ttl);
  }

  delete(key: string): unknown {
    return this.plugged().delete(key);
  }

  private plugged(): ICacheStorage {
    if (!this.target) throw new Error(`Storage "${this.name}" is not provided.`);
    return this.target;
  }
}

const storages = new Map<string, ProvidedStorage>();

/** The stand-in for a name, created on first use. */
export const providedStorage = (name: string): ProvidedStorage => {
  let storage = storages.get(name);
  if (!storage) storages.set(name, (storage = new ProvidedStorage(name)));
  return storage;
};

/** The token a provided storage is registered under, for `overrideProvider`. */
export const cacheStorageToken = (name = "default"): string => `omacache:storage:${name}`;
