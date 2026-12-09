import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal, ok, rejects, throws } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Cache } from "../cache";
import { CacheEngine } from "../engine";
import { failureMessage } from "../logger";
import { RecordedLogs, recordLogs } from "./support/recording-logger";
import { sharing, storageFixtures, withStorage } from "./support/storages";
import { deferred, sleep } from "./support/util";

let logs: RecordedLogs;
beforeEach(() => {
  logs = recordLogs();
});
afterEach(() => logs.restore());

for (const fixture of storageFixtures) {
  describe(`persistent cache: ${fixture.name}`, () => {
    it("fills on the first call and serves later calls from the cache", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent();
        let calls = 0;
        class Service {
          @Persistent({ key: "config" })
          async config() {
            return { version: ++calls };
          }
        }
        const service = new Service();

        deepEqual(await service.config(), { version: 1 });
        deepEqual(await service.config(), { version: 1 });
        equal(calls, 1);
        CacheEngine.for(storage).release();
      }));

    it("rejects a call with arguments", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent();
        class Service {
          @Persistent({ key: "config" })
          async config() {
            return 1;
          }
        }
        const config = new Service().config as (...args: unknown[]) => Promise<number>;

        await rejects(config(1), /arguments are not supported for persistent cache/);
      }));

    it("refreshes on its interval without being called", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent();
        let calls = 0;
        class Service {
          @Persistent({ key: "config", refreshInterval: 50 })
          async config() {
            return ++calls;
          }
        }
        const service = new Service();
        equal(await service.config(), 1);

        await sleep(220);
        const refreshed = calls;
        ok(refreshed >= 3, `expected at least 2 refreshes, the original ran ${refreshed} times`);

        // the read is a hit on the refreshed value, it does not compute
        const value = await service.config();
        ok(value >= 3);
        ok(calls - refreshed <= 1);
        CacheEngine.for(storage).release();
      }));

    it("keeps serving the previous value when a refresh fails", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent();
        let calls = 0;
        class Service {
          @Persistent({ key: "config", refreshInterval: 50 })
          async config() {
            if (++calls > 1) throw new Error("db timeout during refresh");
            return "first";
          }
        }
        const service = new Service();
        equal(await service.config(), "first");

        await sleep(220);

        ok(calls >= 3);
        equal(await service.config(), "first");
        deepEqual(logs.errors, [failureMessage("refresh", "config")]);
        CacheEngine.for(storage).release();
      }));

    it("stops refreshing once released", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent();
        let calls = 0;
        class Service {
          @Persistent({ key: "config", refreshInterval: 50 })
          async config() {
            return ++calls;
          }
        }
        await new Service().config();
        await sleep(120);

        CacheEngine.for(storage).release();
        await sleep(30); // a refresh that had already started may finish
        const afterRelease = calls;
        await sleep(200);

        equal(calls, afterRelease);
        deepEqual(logs.errors, []); // a timer left running would report failed refreshes
      }));

    for (const where of ["the declaring class", "another class"] as const) {
      it(`is refilled after a bust from ${where}, without waiting for a reader`, () =>
        withStorage(fixture, async (storage) => {
          const cache = Cache({ storage });
          const Persistent = cache.persistent();
          const Bust = cache.bust();
          const db = { value: "old" };
          let calls = 0;
          class Service {
            @Persistent({ key: "config" })
            async config() {
              calls++;
              return db.value;
            }
            @Bust({ key: "config" })
            async update() {
              db.value = "new";
            }
          }
          class Admin {
            @Bust({ key: "config" })
            async update() {
              db.value = "new";
            }
          }
          const service = new Service();
          equal(await service.config(), "old");

          await (where === "another class" ? new Admin() : service).update();
          await sleep(50);
          equal(calls, 2); // refilled by the bust, nobody read yet

          equal(await service.config(), "new");
          equal(calls, 2);
          CacheEngine.for(storage).release();
        }));
    }

    it("holds the post-write value after a read that overlapped the write", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Persistent = cache.persistent();
        const Bust = cache.bust();
        const db = { value: "old" };
        const slowRead = deferred();
        let calls = 0;
        class Service {
          @Persistent({ key: "config" })
          async config() {
            const seen = db.value;
            if (++calls === 1) await slowRead.promise;
            return seen;
          }
          @Bust({ key: "config" })
          async update() {
            db.value = "new";
          }
        }
        const service = new Service();

        const overlapping = service.config(); // cold cache: computes, has seen "old"
        await sleep(30);
        await service.update();
        slowRead.resolve();
        equal(await overlapping, "old");
        await sleep(50);

        equal(await service.config(), "new");
        equal(await service.config(), "new");
        CacheEngine.for(storage).release();
      }));

    it("makes readers wait for a refill instead of computing themselves", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Persistent = cache.persistent();
        const Bust = cache.bust();
        const db = { value: "old" };
        let calls = 0;
        class Service {
          @Persistent({ key: "config" })
          async config() {
            calls++;
            const seen = db.value;
            await sleep(80);
            return seen;
          }
          @Bust({ key: "config" })
          async update() {
            db.value = "new";
          }
        }
        const service = new Service();
        await service.config();

        await service.update(); // the refill is now under way
        const values = await Promise.all(Array.from({ length: 10 }, () => service.config()));

        deepEqual(new Set(values), new Set(["new"]));
        equal(calls, 2);
        CacheEngine.for(storage).release();
      }));

    it("does not keep a value from a fill that began before another process's bust", () =>
      withStorage(fixture, async (storage) => {
        const db = { value: "old" };
        // The same application code in two processes sharing the storage.
        const run = (ownStorage: typeof storage) => {
          const cache = Cache({ storage: ownStorage });
          const Persistent = cache.persistent();
          const Bust = cache.bust();
          const gate = { wait: Promise.resolve() };
          class Service {
            @Persistent({ key: "config" })
            async config() {
              const seen = db.value;
              await gate.wait;
              return seen;
            }
            @Bust({ key: "config" })
            async update() {
              db.value = "new";
            }
          }
          return { service: new Service(), gate, engine: CacheEngine.for(ownStorage) };
        };
        const a = run(storage);
        const b = run(sharing(storage));
        equal(await a.service.config(), "old");
        equal(await b.service.config(), "old");

        // a refreshes: its fill has read the old data and is still under way
        const aGate = deferred();
        a.gate.wait = aGate.promise;
        const refresh = a.engine.fill("config");
        await sleep(30);

        // b writes and busts; its refill is slow as well
        const bGate = deferred();
        b.gate.wait = bGate.promise;
        await b.service.update();

        // a reader in a misses (the token is new) and waits for a's fill
        const reader = a.service.config();
        await sleep(30);

        bGate.resolve(); // b's refill stores the new value
        await sleep(30);
        aGate.resolve(); // a's old fill ends
        await refresh;
        await reader;
        await sleep(30);

        a.gate.wait = b.gate.wait = Promise.resolve();
        equal(await a.service.config(), "new");
        equal(await b.service.config(), "new");
        a.engine.release();
        b.engine.release();
      }));

    it("refuses a second declaration of the same key, naming both methods", () =>
      withStorage(fixture, async (storage) => {
        const first = Cache({ storage }).persistent();
        const second = Cache({ storage }).persistent(); // same storage object, other factory
        class Service {
          @first({ key: "config" })
          async config() {
            return 1;
          }
        }
        void Service;

        throws(() => {
          class Other {
            @second({ key: "config" })
            async again() {
              return 2;
            }
          }
          return Other;
        }, /"config".*Service\.config.*Other\.again/);
      }));

    it("is refilled by a bust built from another Cache() on the same storage object", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent();
        const Bust = Cache({ storage }).bust();
        let calls = 0;
        class Service {
          @Persistent({ key: "config" })
          async config() {
            return ++calls;
          }
        }
        class Admin {
          @Bust({ key: "config" })
          async update() {}
        }
        const service = new Service();
        await service.config();

        await new Admin().update();
        await sleep(50);

        equal(await service.config(), 2);
        equal(calls, 2);
        CacheEngine.for(storage).release();
      }));

    it("warns once when a required key is used without the module", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent({ required: true });
        class Service {
          @Persistent({ key: "config" })
          async config() {
            return 1;
          }
          @Persistent({ key: "optional", required: false })
          async optional() {
            return 2;
          }
        }
        const service = new Service();

        await service.config();
        await service.config();
        await service.optional();

        deepEqual(logs.warnings, [failureMessage("requiredWithoutModule", "config")]);
        CacheEngine.for(storage).release();
      }));
  });
}

describe("persistent cache: process", () => {
  it("does not keep the process alive with its refresh timer", () => {
    const script = join(__dirname, "support", "exit-with-timer.ts");
    const child = spawnSync(
      process.execPath,
      ["-r", "ts-node/register/transpile-only", script],
      { timeout: 20_000, encoding: "utf8" }
    );

    equal(child.signal, null, `the process had to be killed: ${child.stderr}`);
    equal(child.status, 0, child.stderr);
  });

  it("refuses a refresh interval that is not a positive number, naming the key", () => {
    const Persistent = Cache().persistent();
    // 2 ** 31 ms is more than a timer can hold: Node would fire it every millisecond
    for (const refreshInterval of [0, -1, NaN, Infinity, 2 ** 31]) {
      throws(() => Persistent({ key: "bad-interval", refreshInterval }), /"bad-interval"/);
    }
  });
});
