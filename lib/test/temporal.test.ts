import { describe, it } from "node:test";
import { deepEqual, equal, rejects, throws } from "node:assert/strict";
import { Cache } from "../cache";
import { storageFixtures, withStorage } from "./support/storages";
import { deferred, sleep } from "./support/util";

const MINUTE = 60_000;

for (const fixture of storageFixtures) {
  describe(`temporal cache: ${fixture.name}`, () => {
    it("runs the original once and serves later calls from the cache", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        let calls = 0;
        class Service {
          @Temporal({ key: "greeting", ttl: MINUTE })
          async greet() {
            calls++;
            return { text: "hello" };
          }
        }
        const service = new Service();

        deepEqual(await service.greet(), { text: "hello" });
        deepEqual(await service.greet(), { text: "hello" });
        equal(calls, 1);
      }));

    it("keeps one entry per combination of the selected arguments", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        const seen: string[] = [];
        class Service {
          @Temporal({ key: "user", ttl: MINUTE, paramIndex: [0, 2] })
          async find(id: number, trace: string, locale: string) {
            seen.push(`${id}/${trace}/${locale}`);
            return `${id}-${locale}`;
          }
        }
        const service = new Service();

        equal(await service.find(1, "a", "ko"), "1-ko");
        equal(await service.find(1, "b", "ko"), "1-ko"); // trace is not selected
        equal(await service.find(2, "a", "ko"), "2-ko");
        equal(await service.find(1, "a", "en"), "1-en");
        deepEqual(seen, ["1/a/ko", "2/a/ko", "1/a/en"]);
      }));

    it("does not let different Maps share an entry", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        class Service {
          @Temporal({ key: "tenant", ttl: MINUTE, paramIndex: [0] })
          async name(filter: Map<string, number>) {
            return [...filter.keys()].join(",");
          }
        }
        const service = new Service();

        equal(await service.name(new Map([["tenantA", 1]])), "tenantA");
        equal(await service.name(new Map([["tenantB", 1]])), "tenantB");
      }));

    it("treats objects that differ only in property order as the same entry", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        let calls = 0;
        class Service {
          @Temporal({ key: "list", ttl: MINUTE, paramIndex: [0] })
          async list(query: { page: number; size: number }) {
            calls++;
            return query.page * query.size;
          }
        }
        const service = new Service();

        await service.list({ page: 1, size: 10 });
        await service.list({ size: 10, page: 1 });
        equal(calls, 1);
      }));

    it("caches null and undefined results", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        const calls = { null: 0, undefined: 0 };
        class Service {
          @Temporal({ key: "missing-user", ttl: MINUTE })
          async findNull() {
            calls.null++;
            return null;
          }
          @Temporal({ key: "nothing", ttl: MINUTE })
          async findUndefined() {
            calls.undefined++;
            return undefined;
          }
        }
        const service = new Service();

        for (let i = 0; i < 5; i++) {
          equal(await service.findNull(), null);
          equal(await service.findUndefined(), undefined);
        }
        deepEqual(calls, { null: 1, undefined: 1 });
      }));

    it("runs the original once for 100 concurrent calls on a cold entry", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        let calls = 0;
        class Service {
          @Temporal({ key: "heavy", ttl: MINUTE, paramIndex: [0] })
          async heavy(id: number) {
            calls++;
            await sleep(30);
            return id;
          }
        }
        const service = new Service();

        const results = await Promise.all(Array.from({ length: 100 }, () => service.heavy(7)));

        equal(calls, 1);
        deepEqual(new Set(results), new Set([7]));
      }));

    it("gives a failed shared computation's error to every waiting caller, then computes again", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        let calls = 0;
        const gate = deferred();
        class Service {
          @Temporal({ key: "flaky", ttl: MINUTE })
          async load() {
            calls++;
            if (calls === 1) {
              await gate.promise;
              throw new Error("db timeout");
            }
            return "ok";
          }
        }
        const service = new Service();

        const waiting = [service.load(), service.load(), service.load()];
        const outcomes = Promise.allSettled(waiting);
        await sleep(20);
        gate.resolve();

        for (const outcome of await outcomes) {
          equal(outcome.status, "rejected");
          equal((outcome as PromiseRejectedResult).reason.message, "db timeout");
        }
        equal(calls, 1);

        equal(await service.load(), "ok");
        equal(await service.load(), "ok");
        equal(calls, 2);
      }));

    it("computes again once the ttl has ended", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        let calls = 0;
        class Service {
          @Temporal({ key: "short", ttl: 50 })
          async load() {
            return ++calls;
          }
        }
        const service = new Service();

        equal(await service.load(), 1);
        equal(await service.load(), 1);
        await sleep(200);
        equal(await service.load(), 2);
      }));

    it("uses the default ttl, and an option on the decorator overrides it", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal({ ttl: 50 });
        const calls = { byDefault: 0, overridden: 0 };
        class Service {
          @Temporal({ key: "by-default" })
          async byDefault() {
            return ++calls.byDefault;
          }
          @Temporal({ key: "overridden", ttl: MINUTE })
          async overridden() {
            return ++calls.overridden;
          }
        }
        const service = new Service();

        await service.byDefault();
        await service.overridden();
        await sleep(200);
        await service.byDefault();
        await service.overridden();

        deepEqual(calls, { byDefault: 2, overridden: 1 });
      }));

    it("keeps `this` pointing at the instance", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        class Service {
          prefix = "svc";
          @Temporal({ key: "this", ttl: MINUTE })
          async load() {
            return `${this.prefix}-value`;
          }
        }

        equal(await new Service().load(), "svc-value");
      }));

    it("works with a key containing colons and non-ASCII text", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        let calls = 0;
        class Service {
          @Temporal({ key: "유저:목록", ttl: MINUTE, paramIndex: [0] })
          async list(page: number) {
            calls++;
            return `page-${page}`;
          }
        }
        const service = new Service();

        equal(await service.list(1), "page-1");
        equal(await service.list(1), "page-1");
        equal(await service.list(2), "page-2");
        equal(calls, 2);
      }));

    it("identifies a position the caller did not pass as undefined instead of failing", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        let calls = 0;
        class Service {
          @Temporal({ key: "optional", ttl: MINUTE, paramIndex: [3] })
          async load(id: number) {
            calls++;
            return id;
          }
        }
        const service = new Service();

        equal(await service.load(1), 1);
        equal(await service.load(1), 1);
        equal(calls, 1);
      }));

    it("rejects an argument it cannot identify without running the original", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal();
        let calls = 0;
        class Service {
          @Temporal({ key: "callback", ttl: MINUTE, paramIndex: [0] })
          async load(callback: () => void) {
            calls++;
            return callback;
          }
        }

        await rejects(new Service().load(() => {}), TypeError);
        equal(calls, 0);
      }));
  });
}

describe("temporal cache: ttl", () => {
  it("refuses a decorator with no usable ttl, naming the key", () => {
    const cache = Cache();
    const withoutDefault = cache.temporal() as unknown as (options: object) => unknown;

    throws(() => withoutDefault({ key: "no-ttl" }), /"no-ttl"/);
    for (const ttl of [0, -1, NaN, Infinity]) {
      throws(() => withoutDefault({ key: "bad-ttl", ttl }), /"bad-ttl"/);
    }
    throws(() => (cache.temporal as Function)({ ttl: 0 })({ key: "bad-default" }), /"bad-default"/);
  });
});
