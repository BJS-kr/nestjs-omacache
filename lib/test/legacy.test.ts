// The 1.x form, `cache({ kind, ... })`, kept until 3.0.
import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal, ok, rejects, throws } from "node:assert/strict";
import { Cache } from "../cache";
import { CacheEngine } from "../engine";
import { DefaultStorage } from "../default.storage";
import { RecordedLogs, recordLogs } from "./support/recording-logger";
import { sleep } from "./support/util";

let logs: RecordedLogs;
beforeEach(() => {
  logs = recordLogs();
});
afterEach(() => logs.restore());

describe("deprecated kind form", () => {
  it("caches a temporal method by the arguments in paramIndex", async () => {
    const cache = Cache();
    let calls = 0;
    class Service {
      @cache({ kind: "temporal", key: "user", ttl: 60_000, paramIndex: [0] })
      async user(id: number, _requestId: string) {
        return { id, calls: ++calls };
      }
    }
    const service = new Service();

    deepEqual(await service.user(1, "a"), { id: 1, calls: 1 });
    deepEqual(await service.user(1, "b"), { id: 1, calls: 1 });
    deepEqual(await service.user(2, "c"), { id: 2, calls: 2 });
  });

  it("lets a temporal entry expire after its ttl", async () => {
    const cache = Cache({ storage: new DefaultStorage() });
    let calls = 0;
    class Service {
      @cache({ kind: "temporal", key: "short", ttl: 40 })
      async load() {
        return ++calls;
      }
    }
    const service = new Service();

    equal(await service.load(), 1);
    await sleep(80);
    equal(await service.load(), 2);
  });

  it("refreshes a persistent method every refreshIntervalSec seconds", async () => {
    const storage = new DefaultStorage();
    const cache = Cache({ storage });
    let calls = 0;
    class Service {
      @cache({ kind: "persistent", key: "config", refreshIntervalSec: 0.05 })
      async config() {
        return ++calls;
      }
    }
    const service = new Service();
    equal(await service.config(), 1);

    await sleep(180);

    ok(calls >= 3, `expected refreshes, the original ran ${calls} times`);
    ok((await service.config()) >= 3);
    CacheEngine.for(storage).release();
  });

  it("does not refresh a persistent method without refreshIntervalSec", async () => {
    const cache = Cache({});
    let calls = 0;
    class Service {
      @cache({ kind: "persistent", key: "config" })
      async config() {
        return ++calls;
      }
      @cache({ kind: "persistent", key: "zero", refreshIntervalSec: 0 })
      async zero() {
        return ++calls;
      }
    }
    const service = new Service();
    equal(await service.config(), 1);
    equal(await service.zero(), 2);

    await sleep(100);

    equal(calls, 2);
    await rejects(
      (service.config as (...args: unknown[]) => Promise<number>)(1),
      /arguments are not supported for persistent cache/
    );
  });

  it("busts one entry, every entry of a key, and additional keys", async () => {
    const cache = Cache();
    const ran = { user: 0, posts: 0 };
    class Service {
      @cache({ kind: "temporal", key: "user", ttl: 60_000, paramIndex: [0] })
      async user(id: number) {
        return `${id}:${++ran.user}`;
      }
      @cache({ kind: "temporal", key: "posts", ttl: 60_000, paramIndex: [0] })
      async posts(userId: number) {
        return `${userId}:${++ran.posts}`;
      }
      @cache({ kind: "bust", key: "user", paramIndex: [0] })
      async rename(_id: number) {}
      @cache({
        kind: "bust",
        key: "user",
        bustAllChildren: true,
        addition: [{ key: "posts", paramIndex: [0] }],
      })
      async purge(_userId: number) {}
    }
    const service = new Service();
    equal(await service.user(1), "1:1");
    equal(await service.user(2), "2:2");
    equal(await service.posts(1), "1:1");
    equal(await service.posts(2), "2:2");

    await service.rename(1);
    equal(await service.user(1), "1:3"); // busted
    equal(await service.user(2), "2:2"); // untouched

    await service.purge(1);
    equal(await service.user(1), "1:4");
    equal(await service.user(2), "2:5");
    equal(await service.posts(1), "1:3"); // the additional key, by its own argument
    equal(await service.posts(2), "2:2");
  });

  it("can decorate a synchronous method, which then returns a promise", async () => {
    const cache = Cache();
    let calls = 0;
    class Service {
      @cache({ kind: "temporal", key: "sync", ttl: 60_000 })
      load() {
        return ++calls;
      }
      @cache({ kind: "persistent", key: "sync-config" })
      config() {
        return "value";
      }
      @cache({ kind: "bust", key: "sync" })
      change() {
        return "changed";
      }
    }
    const service = new Service();

    const first = service.load();
    ok((first as unknown) instanceof Promise);
    equal(await first, 1);
    equal(await service.load(), 1);
    equal(await service.config(), "value");
    equal(await service.change(), "changed");
    equal(await service.load(), 2);
  });

  it("returns the descriptor from the decorator, as 1.x did", () => {
    const cache = Cache();
    const descriptor: PropertyDescriptor = { value: async () => 1, configurable: true };

    const returned = cache({ kind: "temporal", key: "descriptor", ttl: 1000 })({}, "method", descriptor);

    equal(returned, descriptor);
  });

  it("refuses a kind it does not know, naming the key", () => {
    const cache = Cache();

    throws(
      () => cache({ kind: "forever", key: "odd" } as never),
      /"forever".*"odd"|"odd".*"forever"/
    );
  });
});
