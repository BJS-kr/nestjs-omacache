import Redis from "ioredis";
import { ICacheStorage } from "../lib";

/**
 * A client that fails fast. Omacache treats a failed storage call as a cache
 * miss, but it cannot do anything about a call that never settles, and by
 * default ioredis queues commands while it is disconnected.
 */
export const createFailFastIoredis = (url: string) =>
  new Redis(url, {
    // reject a command the server has not answered in time
    commandTimeout: 500,
    // reject right away while disconnected instead of queueing
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });

export class IoredisStorage implements ICacheStorage {
  constructor(private readonly client: Redis) {}

  async get(key: string) {
    const json = await this.client.get(key);
    return json === null ? undefined : JSON.parse(json);
  }

  async set(key: string, value: unknown, ttl?: number) {
    const json = JSON.stringify(value);
    if (ttl) {
      await this.client.set(key, json, "PX", Math.ceil(ttl));
    } else {
      await this.client.set(key, json);
    }
  }

  async delete(key: string) {
    await this.client.del(key);
  }
}
