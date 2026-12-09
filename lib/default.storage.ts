import { LRUCache } from "lru-cache";
import { ICacheStorage } from "./types";

/**
 * In-memory storage that evicts the least recently used value beyond `max`.
 * It hands the same object to every caller, so mutating a cached result
 * mutates the cache.
 */
export class DefaultStorage implements ICacheStorage {
  readonly #storage: LRUCache<string, any>;

  constructor(max: number = 10000) {
    this.#storage = new LRUCache({ max });
  }

  get(key: string): unknown {
    return this.#storage.get(key);
  }

  set(key: string, value: unknown, ttl?: number): void {
    this.#storage.set(key, value, { ttl });
  }

  delete(key: string): boolean {
    return this.#storage.delete(key);
  }

  has(key: string): boolean {
    return this.#storage.has(key);
  }

  clear(): void {
    this.#storage.clear();
  }
}
