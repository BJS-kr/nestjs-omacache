import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { Cache } from "../cache";
import { failureMessage } from "../logger";
import { FlakyStorage } from "./support/flaky-storage";
import { RecordedLogs, recordLogs } from "./support/recording-logger";
import { sleep } from "./support/util";

const MINUTE = 60_000;

const unhandled: unknown[] = [];
process.on("unhandledRejection", (reason) => unhandled.push(reason));

let logs: RecordedLogs;
beforeEach(() => {
  logs = recordLogs();
});
afterEach(async () => {
  logs.restore();
  // let any promise nobody waited for settle before judging
  await sleep(20);
  deepEqual(unhandled, [], "a promise rejected without anyone handling it");
});

for (const throwSync of [false, true]) {
  const how = throwSync ? "throws" : "rejects";

  describe(`temporal cache on a storage that ${how}`, () => {
    it("runs the original when reading fails, and does not try to store the result", async () => {
      const storage = new FlakyStorage();
      storage.throwSync = throwSync;
      storage.failGet = true;
      const Temporal = Cache({ storage }).temporal();
      let calls = 0;
      class Service {
        @Temporal({ key: "user", ttl: MINUTE })
        async load() {
          return ++calls;
        }
      }
      const service = new Service();

      equal(await service.load(), 1);

      equal(storage.calls.set, 0);
      deepEqual(logs.errors, [failureMessage("read", "user")]);
    });

    it("returns the result when storing fails", async () => {
      const storage = new FlakyStorage();
      storage.throwSync = throwSync;
      storage.failSet = true;
      const Temporal = Cache({ storage }).temporal();
      class Service {
        @Temporal({ key: "user", ttl: MINUTE })
        async load() {
          return "value";
        }
      }

      equal(await new Service().load(), "value");
      await sleep(20);

      deepEqual(logs.errors, [failureMessage("store", "user")]);
    });

    it("returns the result when storing the entry fails after its token was stored", async () => {
      const storage = new FlakyStorage();
      storage.throwSync = throwSync;
      const Temporal = Cache({ storage }).temporal();
      let calls = 0;
      class Service {
        @Temporal({ key: "user", ttl: MINUTE, paramIndex: [0] })
        async load(id: number) {
          calls++;
          return `value-${id}`;
        }
      }
      const service = new Service();
      await service.load(1); // the key now has a token

      storage.failSet = true;
      equal(await service.load(2), "value-2");
      await sleep(20);

      deepEqual(logs.errors, [failureMessage("store", "user")]);
      equal(calls, 2);
    });

    it("caches again once the storage works again", async () => {
      const storage = new FlakyStorage();
      storage.throwSync = throwSync;
      storage.failGet = true;
      storage.failSet = true;
      const Temporal = Cache({ storage }).temporal();
      let calls = 0;
      class Service {
        @Temporal({ key: "user", ttl: MINUTE })
        async load() {
          return ++calls;
        }
      }
      const service = new Service();
      equal(await service.load(), 1);
      equal(await service.load(), 2);

      storage.failGet = false;
      storage.failSet = false;

      equal(await service.load(), 3);
      equal(await service.load(), 3);
      equal(await service.load(), 3);
    });
  });
}

for (const throwSync of [false, true]) {
  const how = throwSync ? "throws" : "rejects";

  describe(`bust on a storage that ${how}`, () => {
    it("returns the original's result and logs every failed bust", async () => {
      const storage = new FlakyStorage();
      storage.throwSync = throwSync;
      const cache = Cache({ storage });
      const Temporal = cache.temporal({ ttl: MINUTE });
      const Bust = cache.bust();
      class Service {
        @Temporal({ key: "user", paramIndex: [0] })
        async find(id: number) {
          return id;
        }
        @Bust({ key: "user", paramIndex: [0] })
        async updateOne(id: number) {
          return "one";
        }
        @Bust({ key: "user", bustAllChildren: true })
        async updateAll() {
          return "all";
        }
      }
      const service = new Service();
      await service.find(1);

      storage.failDelete = true;
      storage.failSet = true;
      for (let i = 0; i < 5; i++) {
        equal(await service.updateOne(1), "one");
        equal(await service.updateAll(), "all");
      }

      deepEqual(logs.errors, Array(10).fill(failureMessage("bust", "user")));
    });
  });
}
