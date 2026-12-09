import { DefaultStorage } from "../../default.storage";
import { ICacheStorage } from "../../types";

/** An in-memory storage whose calls can be made to fail. */
export class FlakyStorage implements ICacheStorage {
  readonly inner = new DefaultStorage();
  failGet = false;
  failSet = false;
  failDelete = false;
  /** Fail by throwing from the call instead of returning a rejected promise. */
  throwSync = false;
  calls = { get: 0, set: 0, delete: 0 };

  private fail(): Promise<never> {
    const error = new Error("ECONNRESET (storage down)");
    if (this.throwSync) throw error;
    return Promise.reject(error);
  }

  get(key: string) {
    this.calls.get++;
    return this.failGet ? this.fail() : this.inner.get(key);
  }

  set(key: string, value: unknown, ttl?: number) {
    this.calls.set++;
    return this.failSet ? this.fail() : this.inner.set(key, value, ttl);
  }

  delete(key: string) {
    this.calls.delete++;
    return this.failDelete ? this.fail() : this.inner.delete(key);
  }
}
