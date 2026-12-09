// What only a real Redis can show: several connections on one database, a
// server that stops answering, a connection that goes away, real expiry.
import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal, ok } from "node:assert/strict";
import Redis from "ioredis";
import { createFailFastIoredis, IoredisStorage } from "../../examples/ioredis.storage";
import { createFailFastNodeRedis, NodeRedisStorage } from "../../examples/node-redis.storage";
import { Cache } from "../cache";
import { CacheEngine } from "../engine";
import { failureMessage } from "../logger";
import { entryKey, serializeArgs, tokenKey } from "../serialize";
import { ICacheStorage } from "../types";
import { RecordedLogs, recordLogs } from "./support/recording-logger";
import { redisRequired, redisUrl } from "./support/storages";
import { deferred, sleep } from "./support/util";

const MINUTE = 60_000;

/** One connection of an application process to the shared Redis. */
interface Connection {
  storage: ICacheStorage;
  drop(): Promise<void>;
  restore(): Promise<void>;
  close(): Promise<void>;
}

interface ClientKind {
  name: string;
  connect(): Promise<Connection>;
}

const ioredis: ClientKind = {
  name: "ioredis",
  connect: async () => {
    const client = createFailFastIoredis(redisUrl!);
    await new Promise<void>((resolve, reject) => {
      client.once("ready", () => resolve());
      client.once("error", reject);
    });
    return {
      storage: new IoredisStorage(client),
      drop: async () => {
        client.disconnect();
        await sleep(50);
      },
      restore: async () => {
        await client.connect();
      },
      close: async () => client.disconnect(),
    };
  },
};

const nodeRedis: ClientKind = {
  name: "node-redis",
  connect: async () => {
    const client = await createFailFastNodeRedis(redisUrl!);
    return {
      storage: new NodeRedisStorage(client),
      drop: async () => {
        client.destroy();
      },
      restore: async () => {
        await client.connect();
      },
      close: async () => {
        if (client.isOpen) client.destroy();
      },
    };
  },
};

/** The data behind the caches: users change with `version`, the config with `settings`. */
interface Db {
  version: number;
  settings: number;
}
const emptyDb = (): Db => ({ version: 0, settings: 0 });

/** The application code of one process: the same classes on its own connection. */
const process_ = (storage: ICacheStorage, db: Db) => {
  const cache = Cache({ storage });
  const Temporal = cache.temporal({ ttl: MINUTE });
  const Persistent = cache.persistent();
  const Bust = cache.bust();

  class Service {
    calls = 0;

    @Temporal({ key: "user", paramIndex: [0] })
    async user(id: number) {
      this.calls++;
      const seen = db.version;
      await sleep(id % 4);
      return `${id}@${seen}`;
    }

    @Bust({ key: "user", paramIndex: [0] })
    async rename(_id: number) {
      db.version++;
    }

    @Bust({ key: "user", bustAllChildren: true })
    async renameAll() {
      await sleep(1);
      db.version++;
    }

    @Persistent({ key: "config" })
    async config() {
      this.calls++;
      return `config@${db.settings}`;
    }

    @Bust({ key: "config" })
    async reconfigure() {
      db.settings++;
    }
  }

  return { service: new Service(), release: () => CacheEngine.for(storage).release() };
};

it("has a Redis to test against when one is required", () => {
  ok(!redisRequired || !!redisUrl, "REDIS_URL is not set. In CI the Redis suite must run.");
});

for (const kind of redisUrl ? [ioredis, nodeRedis] : []) {
  describe(`Redis: ${kind.name}`, () => {
    let logs: RecordedLogs;
    let admin: Redis;
    let cleanups: (() => unknown)[];

    beforeEach(async () => {
      logs = recordLogs();
      cleanups = [];
      admin = new Redis(redisUrl!);
      await admin.flushdb();
    });
    afterEach(async () => {
      for (const cleanup of cleanups.reverse()) await cleanup();
      await admin.quit();
      logs.restore();
    });

    /** A process with its own connection, sharing `db` and the Redis database. */
    const start = async (db: Db) => {
      const connection = await kind.connect();
      const started = process_(connection.storage, db);
      cleanups.push(() => connection.close(), started.release);
      return { ...started, connection };
    };

    /**
     * Storing is not waited for by the call that computed. Before another
     * connection is expected to see an entry, wait until the server has it.
     */
    const stored = async (key: string, ...args: unknown[]) => {
      const argsText = args.length ? serializeArgs(key, args, args.map((_, i) => i)) : "";
      for (let attempt = 0; attempt < 400; attempt++) {
        const [token, entry] = await admin.mget(tokenKey(key), entryKey(key, argsText));
        if (token && entry && JSON.parse(entry).g === JSON.parse(token)) return;
        await sleep(5);
      }
      throw new Error(`The entry of "${key}" for ${JSON.stringify(args)} did not reach the server.`);
    };

    it("lets one process see another's bust of a single entry", async () => {
      const db = emptyDb();
      const a = await start(db);
      const b = await start(db);
      equal(await a.service.user(1), "1@0");
      equal(await a.service.user(2), "2@0");
      await stored("user", 1);
      await stored("user", 2);
      equal(await b.service.user(1), "1@0");
      equal(b.service.calls, 0); // b was served what a stored

      await b.service.rename(1);

      equal(await a.service.user(1), "1@1");
      equal(await a.service.user(2), "2@0");
    });

    it("lets one process see another's bust of a whole key", async () => {
      const db = emptyDb();
      const a = await start(db);
      const b = await start(db);
      equal(await a.service.user(1), "1@0");
      equal(await a.service.user(2), "2@0");

      await b.service.renameAll();

      equal(await a.service.user(1), "1@1");
      equal(await a.service.user(2), "2@1");
      await stored("user", 1);
      equal(await b.service.user(1), "1@1");
      equal(b.service.calls, 0);
    });

    it("does not serve a value one process computed across another's whole-key bust", async () => {
      const db = emptyDb();
      const a = await start(db);
      const b = await start(db);
      const release = deferred();
      const cache = Cache({ storage: a.connection.storage });
      const Temporal = cache.temporal({ ttl: MINUTE });
      class Slow {
        @Temporal({ key: "user", paramIndex: [0] })
        async user(id: number) {
          const seen = db.version;
          await release.promise;
          return `${id}@${seen}`;
        }
      }
      await a.service.user(2); // the key has its token

      const overlapping = new Slow().user(1); // has read the data, not yet returned
      await sleep(30);
      await b.service.renameAll();
      release.resolve();
      equal(await overlapping, "1@0");
      await sleep(30); // whatever it stores has reached the server

      equal(await b.service.user(1), "1@1");
      equal(await a.service.user(1), "1@1");
    });

    it("lets one process see another's bust of a persistent key", async () => {
      const db = emptyDb();
      const a = await start(db);
      const b = await start(db);
      equal(await a.service.config(), "config@0");
      await stored("config");
      equal(await b.service.config(), "config@0");
      equal(b.service.calls, 0);

      await b.service.reconfigure();

      equal(await a.service.config(), "config@1");
      equal(await b.service.config(), "config@1");
    });

    it("recomputes a persistent key busted by a process that does not declare it", async () => {
      const db = emptyDb();
      const a = await start(db);
      const other = await kind.connect();
      cleanups.push(() => other.close());
      const Bust = Cache({ storage: other.storage }).bust();
      class Admin {
        @Bust({ key: "config" })
        async reconfigure() {
          db.settings++;
        }
      }
      equal(await a.service.config(), "config@0");
      // This bust is a plain delete (the busting process cannot know the key
      // is persistent), which a store that lands after it would undo: the
      // documented limit of single-entry busts.
      await stored("config");

      await new Admin().reconfigure();

      equal(await a.service.config(), "config@1");
      equal(await a.service.config(), "config@1");
      equal(a.service.calls, 2);
    });

    it("ends a storm of reads and busts from two processes with every entry current", async () => {
      const db = emptyDb();
      const processes = [await start(db), await start(db)];
      const picked = [0, 0];
      let state = 42;
      const random = (below: number) => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
        return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
      };
      const any = () => {
        const index = random(2);
        picked[index]++;
        return processes[index].service;
      };

      const work: Promise<unknown>[] = [];
      for (let i = 0; i < 300; i++) {
        work.push(any().user(random(20)));
        if (i % 3 === 0) work.push(any().config());
        if (i % 10 === 9) work.push(any().renameAll());
        if (i % 30 === 29) work.push(any().reconfigure());
        if (i % 25 === 24) await sleep(random(4));
      }
      await Promise.all(work);
      await sleep(100); // refills after the last busts

      ok(picked[0] > 100 && picked[1] > 100, `work was split ${picked[0]} / ${picked[1]}`);
      equal(db.version, 30);
      equal(db.settings, 10);
      for (const { service } of processes) {
        for (let id = 0; id < 20; id++) equal(await service.user(id), `${id}@30`);
        equal(await service.config(), "config@10");
      }
      deepEqual(logs.errors, []);
    });

    it("answers from the original method while the server does not answer", async () => {
      const db = emptyDb();
      const { service } = await start(db);
      equal(await service.user(1), "1@0");

      await admin.call("CLIENT", "PAUSE", "1500", "ALL");
      const slowest = Math.max(
        ...(await Promise.all(
          Array.from({ length: 20 }, async (_, id) => {
            const began = Date.now();
            equal(await service.user(id), `${id}@0`);
            return Date.now() - began;
          })
        ))
      );

      ok(slowest < 1000, `a call took ${slowest} ms while the server was paused`);
      equal(service.calls, 21); // nothing was served from the cache, not even user 1
      ok(logs.errors.includes(failureMessage("read", "user")));

      await sleep(1800);
      const before = service.calls;
      equal(await service.user(50), "50@0");
      equal(await service.user(50), "50@0");
      equal(service.calls, before + 1);
    });

    it("answers from the original method while the connection is gone, and caches again once it is back", async () => {
      const db = emptyDb();
      const { service, connection } = await start(db);
      equal(await service.user(1), "1@0");
      await stored("user", 1);

      await connection.drop();
      const slowest = Math.max(
        ...(await Promise.all(
          Array.from({ length: 20 }, async (_, id) => {
            const began = Date.now();
            equal(await service.user(id), `${id}@0`);
            return Date.now() - began;
          })
        ))
      );
      ok(slowest < 1000, `a call took ${slowest} ms while disconnected`);
      equal(service.calls, 21);
      ok(logs.errors.includes(failureMessage("read", "user")));

      await connection.restore();
      const before = service.calls;
      equal(await service.user(1), "1@0"); // still there: stored before the drop
      equal(await service.user(60), "60@0");
      equal(await service.user(60), "60@0");
      equal(service.calls, before + 1);
    });

    it("stores a temporal entry with its ttl, and tokens and persistent values without one", async () => {
      const connection = await kind.connect();
      cleanups.push(() => connection.close(), () => CacheEngine.for(connection.storage).release());
      const cache = Cache({ storage: connection.storage });
      const Temporal = cache.temporal();
      const Persistent = cache.persistent();
      let calls = 0;
      class Service {
        @Temporal({ key: "short", ttl: 100 })
        async short() {
          return ++calls;
        }
        @Persistent({ key: "config" })
        async config() {
          return "value";
        }
      }
      const service = new Service();

      equal(await service.short(), 1);
      await service.config();
      await stored("short");
      await stored("config");

      const ttl = await admin.pttl(entryKey("short", ""));
      ok(ttl > 0 && ttl <= 100, `the entry's ttl is ${ttl} ms`);
      equal(await admin.pttl(tokenKey("short")), -1);
      equal(await admin.pttl(entryKey("config", "")), -1);
      equal(await admin.pttl(tokenKey("config")), -1);

      await sleep(300);
      equal(await admin.exists(entryKey("short", "")), 0);
      equal(await service.short(), 2);
    });

    it("neither reads nor touches what 1.x left in the database", async () => {
      const leftovers: Record<string, string> = {
        user: JSON.stringify("1.x value of a key without arguments"),
        'user:"1"': JSON.stringify("1.x value of user 1"),
        user__ROOT_KEY__: JSON.stringify({ 'user:"1"': 1 }),
      };
      for (const [key, value] of Object.entries(leftovers)) await admin.set(key, value);
      const connection = await kind.connect();
      cleanups.push(() => connection.close());
      const cache = Cache({ storage: connection.storage });
      const Temporal = cache.temporal({ ttl: MINUTE });
      const Bust = cache.bust();
      let calls = 0;
      class Service {
        @Temporal({ key: "user" })
        async all() {
          return `all, computed ${++calls}`;
        }
        @Temporal({ key: "user", paramIndex: [0] })
        async one(id: string) {
          return `${id}, computed ${++calls}`;
        }
        @Bust({ key: "user", bustAllChildren: true })
        async change() {}
      }
      const service = new Service();

      equal(await service.all(), "all, computed 1");
      equal(await service.one("1"), "1, computed 2");
      equal(await service.one("1"), "1, computed 2");
      await service.change();
      equal(await service.one("1"), "1, computed 3");

      for (const [key, value] of Object.entries(leftovers)) equal(await admin.get(key), value);
    });
  });
}
