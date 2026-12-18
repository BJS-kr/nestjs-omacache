import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal, notEqual, ok, throws } from "node:assert/strict";
import { Cache } from "../cache";
import { CacheEngine } from "../engine";
import { failureMessage } from "../logger";
import { RecordedLogs, recordLogs } from "./support/recording-logger";
import { storageFixtures, withStorage } from "./support/storages";
import { deferred, sleep } from "./support/util";

const MINUTE = 60_000;

let logs: RecordedLogs;
beforeEach(() => {
  logs = recordLogs();
});
afterEach(() => logs.restore());

for (const fixture of storageFixtures) {
  describe(`deadline: ${fixture.name}`, () => {
    it("lets a caller after the deadline compute again, and keeps the late result out of the cache", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal({ ttl: MINUTE, deadline: 50 });
        const hung = deferred<string>();
        let calls = 0;
        class Service {
          @Temporal({ key: "slow" })
          async get(): Promise<string> {
            calls++;
            return calls === 1 ? hung.promise : `fresh ${calls}`;
          }
        }
        const service = new Service();

        const first = service.get();
        await sleep(10);
        const joined = service.get(); // within the deadline: joins
        await sleep(70);
        const [second, third] = await Promise.all([service.get(), service.get()]);

        equal(second, "fresh 2");
        equal(third, "fresh 2");
        equal(calls, 2);
        deepEqual(logs.warnings, [failureMessage("deadline", "slow")]);

        hung.resolve("late");
        equal(await first, "late");
        equal(await joined, "late");
        await sleep(20);
        equal(await service.get(), "fresh 2");
        equal(calls, 2);
      }));

    it("keeps sharing a computation with deadline Infinity", () =>
      withStorage(fixture, async (storage) => {
        const Temporal = Cache({ storage }).temporal({ ttl: MINUTE });
        const slow = deferred<string>();
        let calls = 0;
        class Service {
          @Temporal({ key: "slow", deadline: Infinity })
          async get(): Promise<string> {
            calls++;
            return slow.promise;
          }
        }
        const service = new Service();

        const first = service.get();
        await sleep(60);
        const second = service.get();
        slow.resolve("done");

        deepEqual(await Promise.all([first, second]), ["done", "done"]);
        equal(calls, 1);
        deepEqual(logs.warnings, []);
      }));

    it("refreshes again after a refresh has hung past the deadline, and keeps its late value out", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent();
        const hung = deferred<number>();
        let calls = 0;
        class Service {
          @Persistent({ key: "config", refreshInterval: 30, deadline: 50 })
          async config(): Promise<number> {
            calls++;
            return calls === 2 ? hung.promise : calls;
          }
        }
        const service = new Service();
        equal(await service.config(), 1);

        await sleep(250);
        ok(calls >= 3, `refreshes stopped after the hung one: the original ran ${calls} times`);
        ok((await service.config()) >= 3);
        ok(logs.warnings.includes(failureMessage("deadline", "config")));

        hung.resolve(-1);
        await sleep(20);
        notEqual(await service.config(), -1);
        CacheEngine.for(storage).release();
      }));

    it("does not make a reader wait on a refill that has hung past the deadline", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Persistent = cache.persistent();
        const Bust = cache.bust();
        const hung = deferred<string>();
        let calls = 0;
        class Service {
          @Persistent({ key: "config", deadline: 50 })
          async config(): Promise<string> {
            calls++;
            return calls === 2 ? hung.promise : `value ${calls}`;
          }
          @Bust({ key: "config" })
          async update() {}
        }
        const service = new Service();
        equal(await service.config(), "value 1");

        await service.update(); // the refill hangs
        await sleep(70);

        equal(await service.config(), "value 3");
        hung.resolve("late");
        await sleep(20);
        equal(await service.config(), "value 3");
        CacheEngine.for(storage).release();
      }));

    it("does not let a reader join another reader that waits on a refill past the deadline", () =>
      withStorage(fixture, async (storage) => {
        const cache = Cache({ storage });
        const Persistent = cache.persistent();
        const Bust = cache.bust();
        const hung = deferred<string>();
        let calls = 0;
        class Service {
          @Persistent({ key: "config", deadline: 100 })
          async config(): Promise<string> {
            calls++;
            return calls === 2 ? hung.promise : `value ${calls}`;
          }
          @Bust({ key: "config" })
          async update() {}
        }
        const service = new Service();
        equal(await service.config(), "value 1");

        await service.update(); // the refill hangs
        await sleep(40);
        const waiting = service.config(); // within the deadline: waits on the refill
        await sleep(80); // the refill is now past its deadline, the waiting reader is not

        const later = await Promise.race([service.config(), sleep(200).then(() => "still waiting")]);
        equal(later, "value 3");

        hung.resolve("late");
        equal(await waiting, "late");
        CacheEngine.for(storage).release();
      }));
  });
}

describe("deadline: options", () => {
  it("refuses a deadline that is not a positive number, naming the key", () => {
    const cache = Cache();
    const Temporal = cache.temporal();
    const Persistent = cache.persistent();
    // 2 ** 31 ms is more than a timer can hold, and startup waits on one
    for (const deadline of [0, -1, NaN, 2 ** 31]) {
      throws(() => Temporal({ key: "bad-deadline", ttl: MINUTE, deadline }), /"bad-deadline"/);
      throws(() => Persistent({ key: `bad-deadline-${deadline}`, deadline }), /"bad-deadline/);
    }
  });
});
