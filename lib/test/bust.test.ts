import { describe, it } from "node:test";
import { deepEqual, equal, rejects } from "node:assert/strict";
import { Cache } from "../cache";
import { sharing, storageFixtures, withStorage } from "./support/storages";
import { deferred, sleep } from "./support/util";

const MINUTE = 60_000;

for (const fixture of storageFixtures) {
  describe(`bust: ${fixture.name}`, () => {
    it("busts the one entry identified by the arguments and leaves its siblings", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const calls: number[] = [];
        class Service {
          @Temporal({ key: "user", paramIndex: [0] })
          async find(id: number) {
            calls.push(id);
            return `user-${id}`;
          }
          @Bust({ key: "user", paramIndex: [0] })
          async update(id: number, name: string) {
            return `${id}:${name}`;
          }
        }
        const service = new Service();
        await service.find(1);
        await service.find(2);

        equal(await service.update(1, "new"), "1:new");
        await service.find(1);
        await service.find(2);

        deepEqual(calls, [1, 2, 1]);
      }));

    it("busts the argument-less entry when no paramIndex is given", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        let calls = 0;
        class Service {
          @Temporal({ key: "feed" })
          async feed() {
            return ++calls;
          }
          @Bust({ key: "feed" })
          async post() {}
        }
        const service = new Service();

        equal(await service.feed(), 1);
        await service.post();
        equal(await service.feed(), 2);
        equal(await service.feed(), 2);
      }));

    it("busts every entry of a key with bustAllChildren, and no other key", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const calls = { all: 0, one: 0, other: 0 };
        class Service {
          @Temporal({ key: "post" })
          async all() {
            return ++calls.all;
          }
          @Temporal({ key: "post", paramIndex: [0] })
          async one(id: number) {
            calls.one++;
            return id;
          }
          @Temporal({ key: "other" })
          async other() {
            return ++calls.other;
          }
          @Bust({ key: "post", bustAllChildren: true })
          async purge() {}
        }
        const service = new Service();
        const readAll = async () => {
          await service.all();
          await service.one(1);
          await service.one(2);
          await service.other();
        };
        await readAll();
        await readAll();
        deepEqual(calls, { all: 1, one: 2, other: 1 });

        await service.purge();
        await readAll();
        await readAll();

        deepEqual(calls, { all: 2, one: 4, other: 1 });
      }));

    it("busts every additional target, each by its own arguments", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const calls = { user: 0, page: 0, friends: 0 };
        class Service {
          @Temporal({ key: "user", paramIndex: [0] })
          async user(id: number) {
            calls.user++;
            return id;
          }
          @Temporal({ key: "my_page", paramIndex: [0] })
          async page(id: number) {
            calls.page++;
            return id;
          }
          @Temporal({ key: "friends", paramIndex: [0] })
          async friends(id: number) {
            calls.friends++;
            return id;
          }
          @Bust({
            key: "user",
            paramIndex: [0],
            addition: [
              { key: "my_page", paramIndex: [0] },
              { key: "friends", bustAllChildren: true },
            ],
          })
          async modify(id: number, body: object) {
            return body;
          }
        }
        const service = new Service();
        const readAll = async () => {
          await service.user(1);
          await service.user(2);
          await service.page(1);
          await service.page(2);
          await service.friends(1);
          await service.friends(2);
        };
        await readAll();

        await service.modify(1, {});
        await readAll();

        // user 1, my_page 1 and both friends entries were busted
        deepEqual(calls, { user: 3, page: 3, friends: 4 });
      }));

    it("serves the old value while the write is under way and the new value once it returned", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        const db = { value: "old" };
        const committed = deferred();
        let reads = 0;
        class Service {
          @Temporal({ key: "config" })
          async read() {
            reads++;
            return db.value;
          }
          @Bust({ key: "config" })
          async write() {
            await committed.promise;
            db.value = "new";
          }
        }
        const service = new Service();
        equal(await service.read(), "old");

        const writing = service.write();
        equal(await service.read(), "old");
        equal(reads, 1);

        committed.resolve();
        await writing;

        equal(await service.read(), "new");
        equal(await service.read(), "new");
        equal(reads, 2);
      }));

    for (const bustAllChildren of [false, true]) {
      const scope = bustAllChildren ? "the whole key" : "one entry";

      it(`does not keep a value that was being computed when a bust of ${scope} completed`, () =>
        withStorage(fixture, async (storage) => {
          const cache = Cache({ storage });
          const Temporal = cache.temporal({ ttl: MINUTE });
          const Bust = cache.bust();
          const db = { value: "old" };
          const slowRead = deferred();
          let reads = 0;
          class Service {
            @Temporal({ key: "config" })
            async read() {
              reads++;
              const seen = db.value;
              if (reads === 1) await slowRead.promise;
              return seen;
            }
            @Bust({ key: "config", bustAllChildren })
            async write() {
              db.value = "new";
            }
          }
          const service = new Service();

          const early = service.read(); // reads "old" and is still computing
          await sleep(30);
          await service.write();
          slowRead.resolve();
          equal(await early, "old");
          await sleep(30);

          equal(await service.read(), "new");
        }));
    }

    it("does not keep a value another process was computing when the whole key was busted", () =>
      withStorage(fixture, async (storage) => {
        const here = Cache({ storage });
        const there = Cache({ storage: sharing(storage) });
        const db = { value: "old" };
        const slowRead = deferred();
        let reads = 0;
        class Reader {
          @(there.temporal({ ttl: MINUTE })({ key: "config" }))
          async read() {
            reads++;
            const seen = db.value;
            if (reads === 1) await slowRead.promise;
            return seen;
          }
        }
        class Writer {
          @(here.bust()({ key: "config", bustAllChildren: true }))
          async write() {
            db.value = "new";
          }
        }
        const reader = new Reader();

        const early = reader.read();
        await sleep(30);
        await new Writer().write();
        slowRead.resolve();
        equal(await early, "old");
        await sleep(30);

        equal(await reader.read(), "new");
      }));

    it("is seen by another process sharing the storage", () =>
      withStorage(fixture, async (storage) => {
        const here = Cache({ storage });
        const there = Cache({ storage: sharing(storage) });
        let calls = 0;
        class Reader {
          @(here.temporal({ ttl: MINUTE })({ key: "user", paramIndex: [0] }))
          async find(id: number) {
            calls++;
            return id;
          }
        }
        class Writer {
          @(there.bust()({ key: "user", paramIndex: [0] }))
          async updateOne(id: number) {}
          @(there.bust()({ key: "user", bustAllChildren: true }))
          async updateAll() {}
        }
        const reader = new Reader();
        const writer = new Writer();
        await reader.find(1);
        await reader.find(2);

        await writer.updateOne(1);
        await reader.find(1);
        await reader.find(2);
        equal(calls, 3);

        await writer.updateAll();
        await reader.find(1);
        await reader.find(2);
        equal(calls, 5);
      }));

    it("busts when the original throws, and the caller gets the original's error", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        let calls = 0;
        class Service {
          @Temporal({ key: "order" })
          async read() {
            return ++calls;
          }
          @Bust({ key: "order" })
          async write() {
            throw new Error("partially written");
          }
        }
        const service = new Service();
        await service.read();

        await rejects(service.write(), /partially written/);

        equal(await service.read(), 2);
      }));

    it("rejects an argument it cannot identify before running the original", () =>
      withStorage(fixture, async (storage) => {
        const Bust = Cache({ storage }).bust();
        let calls = 0;
        class Service {
          @Bust({ key: "user", addition: [{ key: "feed", paramIndex: [0] }] })
          async update(callback: () => void) {
            calls++;
          }
        }

        await rejects(new Service().update(() => {}), TypeError);
        equal(calls, 0);
      }));

    it("works with a key containing colons and non-ASCII text", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Temporal = cache.temporal({ ttl: MINUTE });
        const Bust = cache.bust();
        let calls = 0;
        class Service {
          @Temporal({ key: "유저:목록", paramIndex: [0] })
          async list(page: number) {
            calls++;
            return page;
          }
          @Bust({ key: "유저:목록", paramIndex: [0] })
          async change(page: number) {}
        }
        const service = new Service();
        await service.list(1);

        await service.change(1);
        await service.list(1);

        equal(calls, 2);
      }));
  });
}
