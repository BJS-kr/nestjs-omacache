import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, doesNotThrow, equal, ok, rejects, throws } from "node:assert/strict";
import { Cache } from "../cache";
import { DefaultStorage } from "../default.storage";
import { failureMessage } from "../logger";
import { ICacheStorage } from "../types";
import { FlakyStorage } from "./support/flaky-storage";
import { RecordedLogs, recordLogs } from "./support/recording-logger";
import { storageFixtures, withStorage } from "./support/storages";
import { deferred, sleep } from "./support/util";

const MINUTE = 60_000;

/** A string-key temporal cache of users, and the declared key over the same entries. */
const users = (storage: ICacheStorage) => {
  const cache = Cache({ storage });
  const Temporal = cache.temporal({ ttl: MINUTE });
  const calls: string[] = [];
  class Service {
    @Temporal({ key: "user", paramIndex: [0] })
    async find(id: string) {
      calls.push(id);
      return `user-${id}`;
    }
  }
  return { service: new Service(), calls, user: cache.key<[string]>("user") };
};

for (const fixture of storageFixtures) {
  describe(`direct bust: ${fixture.name}`, () => {
    it("busts one entry directly", () =>
      withStorage(fixture, async (storage) => {
        const { service, calls, user } = users(storage);
        await service.find("1");
        await service.find("2");

        await user.bust("1");
        await service.find("1");
        await service.find("2");

        deepEqual(calls, ["1", "2", "1"]);
      }));

    it("busts every entry directly", () =>
      withStorage(fixture, async (storage) => {
        const { service, calls, user } = users(storage);
        await service.find("1");
        await service.find("2");

        await user.bustAll();
        await service.find("1");
        await service.find("2");

        deepEqual(calls, ["1", "2", "1", "2"]);
      }));

    it("busts and refills a persistent key directly", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Persistent = cache.persistent();
        let n = 0;
        class Service {
          @Persistent({ key: "config" })
          async config() {
            return ++n;
          }
        }
        const service = new Service();
        equal(await service.config(), 1);

        await cache.key("config").bust();

        equal(await service.config(), 2);
        equal(await service.config(), 2);
      }));

    it("does not store a read that was in flight when the direct bust ran", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const db = { value: "old" };
        const slowRead = deferred<string>();
        let reads = 0;
        class Service {
          @Temporal({ key: "user", paramIndex: [0] })
          async find(_id: string) {
            reads++;
            return reads === 1 ? slowRead.promise : db.value;
          }
        }
        const service = new Service();
        const user = cache.key<[string]>("user");

        const early = service.find("1");
        await sleep(30);
        db.value = "new";
        await user.bust("1");
        slowRead.resolve("old");
        equal(await early, "old");
        await sleep(30);

        equal(await service.find("1"), "new");
        equal(reads, 2);
      }));

    it("reads normally after bustAll on a key never read", () =>
      withStorage(fixture, async (storage) => {
        const { service, calls, user } = users(storage);

        await user.bustAll();
        await service.find("1");
        await service.find("1");

        deepEqual(calls, ["1"]);
      }));

    it("rejects with a TypeError for a value that cannot be identified", () =>
      withStorage(fixture, async (storage) => {
        const user = Cache({ storage }).key<[string]>("user");

        await rejects(user.bust(Symbol() as any), TypeError);
      }));
  });
}

describe("direct bust on a failing storage", () => {
  let logs: RecordedLogs;
  beforeEach(() => {
    logs = recordLogs();
  });
  afterEach(() => logs.restore());

  it("never rejects when the storage fails, and logs", async () => {
    const storage = new FlakyStorage();
    const user = Cache({ storage }).key<[string]>("user");
    storage.failSet = true;
    storage.failDelete = true;

    await user.bustAll();
    await user.bust("1");

    deepEqual(logs.errors, [failureMessage("bust", "user"), failureMessage("bust", "user")]);
  });
});

describe("declaring keys", () => {
  it("refuses a second declaration of a name on one storage, also through another Cache()", () => {
    const storage = new DefaultStorage();
    Cache({ storage }).key("a");

    throws(() => Cache({ storage }).key("a"), /Key "a" is already declared/);
    doesNotThrow(() => Cache({ storage: new DefaultStorage() }).key("a"));
  });

  it("keeps the name it was declared with", () => {
    const user = Cache().key<[string]>("user");
    equal(user.name, "user");
    ok(!("engine" in user));
  });
});
