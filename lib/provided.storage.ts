import { ICacheStorage } from "./types";

/**
 * The storage behind a name given to `Cache({ storage: name })`: a stand-in
 * that `CacheModule.forRootAsync` plugs the real storage into. One per name
 * in the process, so every `Cache()` of a name shares it, and with it the
 * engine, the declared keys and the persistent keys.
 */
export class ProvidedStorage implements ICacheStorage {
  /**
   * What is plugged in, latest last: one entry per application that provides
   * this name. `null` turns caching off. Empty: not provided.
   */
  private readonly plugs: { storage: ICacheStorage | null }[] = [];

  constructor(readonly name: string) {}

  private get target(): ICacheStorage | null | undefined {
    return this.plugs.at(-1)?.storage;
  }

  /** Whether calls on this storage reach a real one. */
  get state(): "unplugged" | "off" | "on" {
    if (this.target === undefined) return "unplugged";
    return this.target === null ? "off" : "on";
  }

  /**
   * Plugs the storage in, or turns caching off with `null`, until the
   * returned function is called. Then the storage plugged before it, if any
   * is still plugged, is used again.
   */
  plug(storage: ICacheStorage | null): () => void {
    const entry = { storage };
    this.plugs.push(entry);
    return () => {
      const at = this.plugs.indexOf(entry);
      if (at >= 0) this.plugs.splice(at, 1);
    };
  }

  /** Takes out the latest plug of `storage`. */
  unplug(storage: ICacheStorage | null): void {
    const at = this.plugs.map((entry) => entry.storage).lastIndexOf(storage);
    if (at >= 0) this.plugs.splice(at, 1);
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
