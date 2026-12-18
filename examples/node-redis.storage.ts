import { createClient } from "redis";
import { ICacheStorage } from "../lib";

/**
 * A client that fails fast. Omacache treats a failed storage call as a cache
 * miss, but it cannot do anything about a call that never settles, and by
 * default node-redis queues commands while it is reconnecting.
 */
export const createFailFastNodeRedis = async (url: string) => {
  const client = createClient({
    url,
    // reject right away while reconnecting instead of queueing
    disableOfflineQueue: true,
    // reject a command the server has not answered in time
    commandOptions: { timeout: 500, rejectInFlight: true },
    socket: { connectTimeout: 1000 },
  });
  // without a listener, a connection error ends the process
  client.on("error", () => {});
  await client.connect();
  return client;
};

type Client = Awaited<ReturnType<typeof createFailFastNodeRedis>>;

export class NodeRedisStorage implements ICacheStorage {
  constructor(private readonly client: Client) {}

  async get(key: string) {
    const json = await this.client.get(key);
    return typeof json === "string" ? JSON.parse(json) : undefined;
  }

  async set(key: string, value: unknown, ttl?: number) {
    const json = JSON.stringify(value);
    if (ttl) {
      await this.client.set(key, json, { PX: Math.ceil(ttl) });
    } else {
      await this.client.set(key, json);
    }
  }

  async delete(key: string) {
    await this.client.del(key);
  }
}
