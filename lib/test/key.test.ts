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

// Regressions for the problems of the 2.1 design
// (docs/superpowers/specs/2026-12-17-declared-keys-design.md) are marked
// "Regression: problem N"; the compile-time ones are in key.types.test.ts.

for (const fixture of storageFixtures) {
  describe(`direct bust: ${fixture.name}`, () => {
    // Regression: problem 4, a bust outside a decorator.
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

    // Regression: problem 4, a bust outside a decorator.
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

for (const fixture of storageFixtures) {
  describe(`decorators on declared keys: ${fixture.name}`, () => {
    // Regression: problem 1, one entry per id rather than one for every call.
    it("reads and busts through { key }", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const user = cache.key<[id: string]>("user");
        const calls: string[] = [];
        class Service {
          @Temporal({ key: user })
          async find(id: string) {
            calls.push(id);
            return `user-${id}`;
          }

          @Bust({ key: user, by: (id: string) => [id] })
          async update(_id: string, _name: string) {}
        }
        const service = new Service();

        await service.find("1");
        await service.find("2");
        await service.update("1", "new name");
        equal(await service.find("1"), "user-1");
        await service.find("2");

        deepEqual(calls, ["1", "2", "1"]);
      }));

    // Regression: problem 3, a value inside an argument.
    it("busts through by from a value inside an argument", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const user = cache.key<[id: string]>("user");
        const calls: string[] = [];
        class Service {
          @Temporal({ key: user })
          async find(id: string) {
            calls.push(id);
            return `user-${id}`;
          }

          @Bust({ key: user, by: (dto: { id: string }) => [dto.id] })
          async rename(_dto: { id: string; name: string }) {}
        }
        const service = new Service();

        await service.find("1");
        await service.find("2");
        await service.rename({ id: "1", name: "new name" });
        await service.find("1");
        await service.find("2");

        deepEqual(calls, ["1", "2", "1"]);
      }));

    // Regression: problem 4, a value outside the arguments.
    it("busts through by from a value outside the arguments", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const profile = cache.key<[userId: string]>("profile");
        const request = { userId: "alice" }; // as a request context would hold it
        const calls: string[] = [];
        class Service {
          @Temporal({ key: profile, by: () => [request.userId] })
          async profile() {
            calls.push(request.userId);
            return `profile of ${request.userId}`;
          }

          @Bust({ key: profile, by: () => [request.userId] })
          async rename(_name: string) {}
        }
        const service = new Service();

        await service.profile();
        request.userId = "bob";
        equal(await service.profile(), "profile of bob");
        await service.rename("Bob");
        await service.profile();
        request.userId = "alice";
        await service.profile();

        deepEqual(calls, ["alice", "bob", "bob"]);
      }));

    it("busts every entry with all: true", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const user = cache.key<[id: string]>("user");
        const calls: string[] = [];
        class Service {
          @Temporal({ key: user })
          async find(id: string) {
            calls.push(id);
            return `user-${id}`;
          }

          @Bust({ key: user, all: true })
          async reindex(_n: number) {}
        }
        const service = new Service();

        await service.find("1");
        await service.find("2");
        await service.reindex(3);
        await service.find("1");
        await service.find("2");

        deepEqual(calls, ["1", "2", "1", "2"]);
      }));

    it("meets string keys in both directions", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const user = cache.key<[id: string]>("user");
        const calls: string[] = [];
        class Declared {
          @Temporal({ key: user })
          async find(id: string) {
            calls.push(`declared ${id}`);
            return id;
          }

          @Bust({ key: user })
          async update(_id: string) {}
        }
        class Named {
          @Temporal({ key: "user", paramIndex: [0] })
          async find(id: string) {
            calls.push(`named ${id}`);
            return id;
          }

          @Bust({ key: "user", paramIndex: [0] })
          async update(_id: string) {}
        }
        const declared = new Declared();
        const named = new Named();

        await declared.find("1");
        await named.find("1"); // the same entry: a hit
        await named.update("1");
        await declared.find("1");
        await declared.update("1");
        await named.find("1");

        deepEqual(calls, ["declared 1", "declared 1", "named 1"]);
      }));

    it("busts each stacked key with the real arguments", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const user = cache.key<[id: string]>("user");
        const feed = cache.key<[owner: string]>("feed");
        type Dto = { id: string; owner: string };
        const calls: string[] = [];
        class Service {
          @Temporal({ key: user })
          async user(id: string) {
            calls.push(`user ${id}`);
            return id;
          }

          @Temporal({ key: feed })
          async feed(owner: string) {
            calls.push(`feed ${owner}`);
            return owner;
          }

          @Bust({ key: user, by: (dto: Dto) => [dto.id] })
          @Bust({ key: feed, by: (dto: Dto) => [dto.owner] })
          async update(_dto: Dto) {}
        }
        const service = new Service();
        const readAll = async () => {
          await service.user("1");
          await service.user("2");
          await service.feed("a");
          await service.feed("b");
        };

        await readAll();
        await service.update({ id: "1", owner: "a" });
        await readAll();

        deepEqual(calls, ["user 1", "user 2", "feed a", "feed b", "user 1", "feed a"]);
      }));

    it("reads a persistent declared key", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Persistent = cache.persistent();
        const Bust = cache.bust();
        const config = cache.key("config");
        let n = 0;
        class Service {
          @Persistent({ key: config })
          async config() {
            return ++n;
          }

          @Bust({ key: config })
          async update() {}
        }
        const service = new Service();

        equal(await service.config(), 1);
        equal(await service.config(), 1);
        await service.update();
        equal(await service.config(), 2);
        equal(await service.config(), 2);
      }));
  });
}

describe("decorators on declared keys", () => {
  it("stops a bust before the write when by throws", async () => {
    const cache = Cache();
    const Bust = cache.bust();
    const user = cache.key<[id: string]>("user");
    let writes = 0;
    class Service {
      @Bust({
        key: user,
        by: (_id: string): [string] => {
          throw new Error("no id");
        },
      })
      async update(_id: string) {
        writes++;
      }
    }

    await rejects(new Service().update("1"), /no id/);
    equal(writes, 0);
  });

  it("identifies { key } by the declared parameters, not by extra arguments a framework passes", async () => {
    const cache = Cache();
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Bust = cache.bust();
    const user = cache.key<[id: string]>("user");
    // What Nest passes after the data to a microservice handler.
    class Context {
      constructor(readonly args: unknown[]) {}
    }
    const calls: string[] = [];
    class Service {
      @Temporal({ key: user })
      async find(id: string) {
        calls.push(`find ${id}`);
        return id;
      }

      @Bust({ key: user })
      async update(_id: string) {}
    }
    const service = new Service();
    const find = service.find as (...args: unknown[]) => Promise<string>;
    const update = service.update as (...args: unknown[]) => Promise<void>;

    await find("1", new Context(["get_user"]));
    await find("1", new Context(["get_user"]));
    await user.bust("1");
    await find("1", new Context(["get_user"]));
    await update.call(service, "1", new Context(["update_user"]));
    await find("1", new Context(["get_user"]));

    deepEqual(calls, ["find 1", "find 1", "find 1"]);
  });

  it("identifies stacked { key } busts by the declared parameters", async () => {
    const cache = Cache();
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Bust = cache.bust();
    const user = cache.key<[id: string]>("user");
    const stats = cache.key("stats");
    const calls: string[] = [];
    class Service {
      @Temporal({ key: user })
      async find(id: string) {
        calls.push(`find ${id}`);
        return id;
      }

      @Temporal({ key: stats })
      async stats() {
        calls.push("stats");
        return 1;
      }

      @Bust({ key: user })
      @Bust({ key: stats, all: true })
      async update(_id: string) {}
    }
    const service = new Service();
    const update = service.update as (...args: unknown[]) => Promise<void>;

    await service.find("1");
    await service.find("2");
    await service.stats();
    await update.call(service, "1", { extra: true });
    await service.find("1");
    await service.find("2");
    await service.stats();

    deepEqual(calls, ["find 1", "find 2", "stats", "find 1", "stats"]);
  });

  it("refuses { key } without by on a method with a rest parameter", () => {
    const cache = Cache();
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Bust = cache.bust();
    const pair = cache.key<[org: string, id: string]>("pair");

    // The metadata counts a rest parameter as one, so only the first argument
    // would identify the entry: find("o", "1") and find("o", "2") would share it.
    throws(() => {
      class Service {
        @Temporal({ key: pair })
        async find(...args: [org: string, id: string]) {
          return args;
        }
      }
      return Service;
    }, /Key "pair" cannot identify Service\.find by its arguments: it has a rest parameter\. Give `by`\./);

    throws(() => {
      class Service {
        @Bust({ key: pair })
        @Bust({ key: cache.key("other"), all: true })
        async update(org: string, ...rest: [id: string]) {
          return [org, ...rest];
        }
      }
      return Service;
    }, /Key "pair" cannot identify Service\.update/);
  });

  it("identifies a method with a rest parameter through by", async () => {
    const cache = Cache();
    const Temporal = cache.temporal({ ttl: MINUTE });
    const pair = cache.key<[org: string, id: string]>("pair");
    const calls: string[] = [];
    class Service {
      @Temporal({ key: pair, by: (org: string, id: string) => [org, id] })
      async find(...args: [org: string, id: string]) {
        calls.push(args.join("/"));
        return args;
      }
    }
    const service = new Service();

    await service.find("o", "1");
    await service.find("o", "2");
    await service.find("o", "1");
    await pair.bust("o", "2");
    await service.find("o", "2");

    deepEqual(calls, ["o/1", "o/2", "o/2"]);
  });

  it("identifies { key } by every argument when the method has no parameter metadata", async () => {
    const cache = Cache();
    const Temporal = cache.temporal({ ttl: MINUTE });
    const user = cache.key<[id: string]>("user");
    const calls: string[] = [];
    // Decorated by hand: no design:paramtypes, as without emitDecoratorMetadata.
    const target = {};
    const descriptor: PropertyDescriptor = {
      value: async (id: string) => {
        calls.push(id);
        return id;
      },
    };
    (Temporal({ key: user }) as any)(target, "find", descriptor);
    const find = descriptor.value as (...args: unknown[]) => Promise<string>;

    await find("1");
    await find("1", "2");
    await user.bust("1");
    await find("1");
    await find("1", "2");

    deepEqual(calls, ["1", "1", "1"]);
  });

  it("refuses by and all on a string key given through options whose type was not checked", () => {
    const cache = Cache();
    const by = (id: string) => [id];
    const temporalOptions: object = { key: "user", ttl: MINUTE, by };
    const bustOptions: object = { key: "user", by };
    const bustAllOptions: object = { key: "user", all: true };
    const additionOptions: object = { key: "feed", addition: [{ key: "user", by }] };

    throws(
      () => cache.temporal()(temporalOptions as any),
      /`by` needs a declared key: key "user" is a string/
    );
    throws(() => cache.bust()(bustOptions as any), /`by` needs a declared key: key "user" is a string/);
    throws(
      () => cache.bust()(bustAllOptions as any),
      /`all` needs a declared key: key "user" is a string/
    );
    throws(
      () => cache.bust()(additionOptions as any),
      /`by` needs a declared key: key "user" is a string/
    );
  });

  it("rejects a by that returns something other than an array", async () => {
    const cache = Cache();
    const Temporal = cache.temporal({ ttl: MINUTE });
    const user = cache.key<[id: string]>("user");
    class Service {
      @Temporal({ key: user, by: (() => "1") as unknown as (id: string) => [string] })
      async find(id: string) {
        return id;
      }
    }

    await rejects(new Service().find("1"), (error: Error) => {
      ok(error instanceof TypeError);
      ok(error.message.includes('key "user"'), error.message);
      return true;
    });
  });

  it("accepts a key from another Cache() on the same storage and refuses one from another storage", () => {
    const storage = new DefaultStorage();
    const user = Cache({ storage }).key<[string]>("user");
    const sameStorage = Cache({ storage }).temporal({ ttl: MINUTE });
    const otherStorage = Cache().temporal({ ttl: MINUTE });

    doesNotThrow(() => {
      class Service {
        @sameStorage({ key: user })
        async find(id: string) {
          return id;
        }
      }
      return Service;
    });
    throws(() => {
      class Service {
        @otherStorage({ key: user })
        async find(id: string) {
          return id;
        }
      }
      return Service;
    }, /declared on another storage/);
  });
});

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
