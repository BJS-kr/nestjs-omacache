import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { Cache } from "../cache";
import { DefaultStorage } from "../default.storage";
import { failureMessage } from "../logger";
import { providedStorage } from "../provided.storage";
import { RecordedLogs, recordLogs } from "./support/recording-logger";

const MINUTE = 60_000;

let logs: RecordedLogs;
beforeEach(() => {
  logs = recordLogs();
});
afterEach(() => logs.restore());

let names = 0;
/** A storage name no other test uses: names are process-wide. */
const freshName = () => `provided-test-${++names}`;

describe("a storage provided by name", () => {
  it("runs the original without caching before the storage is provided, warning once per key", async () => {
    const name = freshName();
    const cache = Cache({ storage: name });
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Bust = cache.bust();
    const user = cache.key<[id: string]>("user");
    let calls = 0;
    class Service {
      @Temporal({ key: user })
      async find(id: string) {
        calls++;
        return id;
      }
      @Bust({ key: user })
      async update(_id: string) {}
    }
    const service = new Service();

    equal(await service.find("1"), "1");
    equal(await service.find("1"), "1");
    await service.update("1");
    await user.bust("1");
    await user.bustAll();

    equal(calls, 2);
    deepEqual(logs.warnings, [
      failureMessage("notProvided", "user", name),
      failureMessage("notProvidedBust", "user", name),
    ]);
    deepEqual(logs.errors, []);
  });

  it("caches once the storage is plugged, and passes through again once unplugged", async () => {
    const name = freshName();
    const Temporal = Cache({ storage: name }).temporal({ ttl: MINUTE });
    let calls = 0;
    class Service {
      @Temporal({ key: "stats" })
      async stats() {
        return ++calls;
      }
    }
    const service = new Service();
    const slot = providedStorage(name);

    const unplug = slot.plug(new DefaultStorage());
    equal(await service.stats(), 1);
    equal(await service.stats(), 1);

    unplug();
    equal(await service.stats(), 2);
    equal(await service.stats(), 3);
  });

  it("runs the original silently when the storage is turned off with null", async () => {
    const name = freshName();
    const cache = Cache({ storage: name });
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Persistent = cache.persistent();
    let calls = 0;
    class Service {
      @Temporal({ key: "stats" })
      async stats() {
        return ++calls;
      }
      @Persistent({ key: "config" })
      async config() {
        return ++calls;
      }
    }
    const service = new Service();
    const unplug = providedStorage(name).plug(null);

    equal(await service.stats(), 1);
    equal(await service.stats(), 2);
    equal(await service.config(), 3);
    equal(await service.config(), 4);
    deepEqual(logs.warnings, []);
    deepEqual(logs.errors, []);
    unplug();
  });

  it("shares keys among the Cache() calls of one name", () => {
    const name = freshName();
    const user = Cache({ storage: name }).key<[id: string]>("user");
    const Temporal = Cache({ storage: name }).temporal({ ttl: MINUTE });
    class Service {
      @Temporal({ key: user })
      async find(id: string) {
        return id;
      }
    }
    equal(typeof Service, "function");
  });
});
