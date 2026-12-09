import { DefaultStorage } from "../../default.storage";
import { ICacheStorage } from "../../types";
import { createFailFastIoredis, IoredisStorage } from "../../../examples/ioredis.storage";
import {
  createFailFastNodeRedis,
  NodeRedisStorage,
} from "../../../examples/node-redis.storage";

export interface OpenStorage {
  storage: ICacheStorage;
  close(): Promise<void>;
}

export interface StorageFixture {
  name: string;
  open(): Promise<OpenStorage>;
}

export const redisUrl = process.env.REDIS_URL;

/** In CI a missing Redis is a failure, not a reason to skip. */
export const redisRequired = !!process.env.CI;

const memory: StorageFixture = {
  name: "memory",
  open: async () => ({ storage: new DefaultStorage(), close: async () => {} }),
};

// Storage keys are built by the library, so a fixture cannot isolate itself
// with a prefix: every open() starts from an empty database.
const ioredis: StorageFixture = {
  name: "ioredis",
  open: async () => {
    const client = createFailFastIoredis(redisUrl!);
    await new Promise<void>((resolve, reject) => {
      client.once("ready", () => resolve());
      client.once("error", reject);
    });
    await client.flushdb();
    return {
      storage: new IoredisStorage(client),
      close: async () => {
        client.disconnect();
      },
    };
  },
};

const nodeRedis: StorageFixture = {
  name: "node-redis",
  open: async () => {
    const client = await createFailFastNodeRedis(redisUrl!);
    await client.flushDb();
    return {
      storage: new NodeRedisStorage(client),
      close: async () => {
        client.destroy();
      },
    };
  },
};

export const redisFixtures: StorageFixture[] = redisUrl ? [ioredis, nodeRedis] : [];

export const storageFixtures: StorageFixture[] = [memory, ...redisFixtures];

/**
 * A distinct storage object over the same data. Engines are per storage
 * object, so this behaves like another process sharing the storage.
 */
export const sharing = (storage: ICacheStorage): ICacheStorage => ({
  get: (key) => storage.get(key),
  set: (key, value, ttl) => storage.set(key, value, ttl),
  delete: (key) => storage.delete(key),
});

/** Runs `body` with a freshly opened storage and closes it afterwards. */
export const withStorage = async (
  fixture: StorageFixture,
  body: (storage: ICacheStorage) => Promise<void>
) => {
  const { storage, close } = await fixture.open();
  try {
    await body(storage);
  } finally {
    await close();
  }
};
