import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal, ok, rejects } from "node:assert/strict";
import {
  BeforeApplicationShutdown,
  INestApplication,
  Injectable,
  Module,
  ModuleMetadata,
} from "@nestjs/common";
import { Test, TestingModuleBuilder } from "@nestjs/testing";
import { Cache } from "../cache";
import { CacheModule } from "../cache.module";
import { DefaultStorage } from "../default.storage";
import { failureMessage } from "../logger";
import { cacheStorageToken, providedStorage } from "../provided.storage";
import { RecordedLogs, recordLogs } from "./support/recording-logger";

const MINUTE = 60_000;

let logs: RecordedLogs;
let apps: INestApplication[];
beforeEach(() => {
  logs = recordLogs();
  apps = [];
});
afterEach(async () => {
  await Promise.all(apps.map((app) => app.close().catch(() => {})));
  logs.restore();
});

/** Counts what is stored, to tell which storage a cache used. */
class CountingStorage extends DefaultStorage {
  sets = 0;
  override set(key: string, value: unknown, ttl?: number): void {
    this.sets++;
    super.set(key, value, ttl);
  }
}

let names = 0;
/** A storage name no other test uses: names are process-wide. */
const freshName = () => `provided-e2e-${++names}`;

const create = async (
  metadata: ModuleMetadata,
  adjust: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder
): Promise<INestApplication> => {
  const moduleRef = await adjust(Test.createTestingModule(metadata).setLogger(logs.sink)).compile();
  const app = moduleRef.createNestApplication();
  apps.push(app);
  return app;
};

describe("CacheModule.forRootAsync", () => {
  it("plugs a storage built from injected providers into decorators built before it", async () => {
    const name = freshName();
    const Temporal = Cache({ storage: name }).temporal({ ttl: MINUTE });
    @Injectable()
    class Settings {
      readonly storage = new CountingStorage();
    }
    @Module({ providers: [Settings], exports: [Settings] })
    class SettingsModule {}
    @Injectable()
    class Service {
      calls = 0;
      @Temporal({ key: "stats" })
      async stats() {
        return ++this.calls;
      }
    }
    const app = await create({
      imports: [
        CacheModule.forRootAsync({
          imports: [SettingsModule],
          storages: {
            [name]: { inject: [Settings], useFactory: (settings: Settings) => settings.storage },
          },
        }),
      ],
      providers: [Service],
    });
    await app.init();
    const service = app.get(Service);

    equal(await service.stats(), 1);
    equal(await service.stats(), 1);
    ok(app.get(Settings).storage.sets > 0);

    await app.close();
    equal(await service.stats(), 2); // not provided any more: runs without caching
    deepEqual(logs.warnings, [failureMessage("notProvided", "stats", name)]);
  });

  it("provides the storage named default with useFactory, which a test can override", async () => {
    const Temporal = Cache({ storage: "default" }).temporal({ ttl: MINUTE });
    const real = new CountingStorage();
    const replacement = new CountingStorage();
    @Injectable()
    class Service {
      @Temporal({ key: "stats" })
      async stats() {
        return 1;
      }
    }
    const app = await create(
      {
        imports: [CacheModule.forRootAsync({ useFactory: async () => real })],
        providers: [Service],
      },
      (builder) => builder.overrideProvider(cacheStorageToken()).useValue(replacement)
    );
    await app.init();

    await app.get(Service).stats();

    equal(real.sets, 0);
    ok(replacement.sets > 0);
  });

  it("turns caching off for a storage whose factory returns null", async () => {
    const name = freshName();
    const cache = Cache({ storage: name });
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Persistent = cache.persistent({ required: true });
    @Injectable()
    class Service {
      calls = 0;
      @Temporal({ key: "stats" })
      async stats() {
        return ++this.calls;
      }
      @Persistent({ key: "config" })
      async config() {
        return ++this.calls;
      }
    }
    const app = await create({
      imports: [CacheModule.forRootAsync({ storages: { [name]: { useFactory: () => null } } })],
      providers: [Service],
    });
    await app.init();
    const service = app.get(Service);

    equal(await service.stats(), 1);
    equal(await service.stats(), 2);
    equal(await service.config(), 3);
    deepEqual(logs.warnings, []);
    deepEqual(logs.errors, []);
  });

  it("fills a required persistent key from the provided storage at startup", async () => {
    const name = freshName();
    const Persistent = Cache({ storage: name }).persistent({ required: true });
    const storage = new CountingStorage();
    @Injectable()
    class Service {
      calls = 0;
      @Persistent({ key: "config" })
      async config() {
        return ++this.calls;
      }
    }
    const app = await create({
      imports: [CacheModule.forRootAsync({ storages: { [name]: { useFactory: () => storage } } })],
      providers: [Service],
    });
    await app.init();

    equal(app.get(Service).calls, 1);
    ok(storage.sets > 0);
    equal(await app.get(Service).config(), 1);
  });

  it("still busts while the application shuts down, before its server has closed", async () => {
    const name = freshName();
    const cache = Cache({ storage: name });
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Bust = cache.bust();
    const storage = new CountingStorage();
    const db = { value: "old" };
    @Injectable()
    class Service implements BeforeApplicationShutdown {
      @Temporal({ key: "value" })
      async read() {
        return db.value;
      }
      @Bust({ key: "value" })
      async write() {
        db.value = "new";
      }
      // As a request still being served while the server drains.
      async beforeApplicationShutdown() {
        await this.write();
      }
    }
    const app = await create({
      imports: [CacheModule.forRootAsync({ storages: { [name]: { useFactory: () => storage } } })],
      providers: [Service],
    });
    await app.init();
    const service = app.get(Service);
    equal(await service.read(), "old");

    await app.close();

    providedStorage(name).plug(storage);
    equal(await service.read(), "new");
    providedStorage(name).unplug(storage);
    deepEqual(logs.warnings, []);
  });

  it("starts with CacheModule imported as well as forRootAsync, filling each persistent key once", async () => {
    const name = freshName();
    const Persistent = Cache({ storage: name }).persistent({ required: true });
    @Injectable()
    class Service {
      calls = 0;
      @Persistent({ key: "config" })
      async config() {
        return ++this.calls;
      }
    }
    @Module({ imports: [CacheModule], providers: [Service], exports: [Service] })
    class FeatureModule {}
    const app = await create({
      imports: [
        CacheModule.forRootAsync({ storages: { [name]: { useFactory: () => new DefaultStorage() } } }),
        FeatureModule,
      ],
    });

    await app.init();

    equal(app.get(Service).calls, 1);
  });

  it("returns a name to the storage of an application still alive when another one closes", async () => {
    const name = freshName();
    const Temporal = Cache({ storage: name }).temporal({ ttl: MINUTE });
    const first = new CountingStorage();
    const second = new CountingStorage();
    @Injectable()
    class Service {
      @Temporal({ key: "stats" })
      async stats() {
        return 1;
      }
    }
    const build = (storage: CountingStorage) =>
      create({
        imports: [CacheModule.forRootAsync({ storages: { [name]: { useFactory: () => storage } } })],
        providers: [Service],
      });
    const a = await build(first);
    await a.init();
    const b = await build(second);
    await b.init();

    await b.close();
    await a.get(Service).stats();

    ok(first.sets > 0);
    equal(second.sets, 0);
    deepEqual(logs.warnings, []);
  });

  it("fails startup when a decorator uses a storage name that is not provided", async () => {
    const name = freshName();
    const Temporal = Cache({ storage: name }).temporal({ ttl: MINUTE });
    @Injectable()
    class Service {
      @Temporal({ key: "stats" })
      async stats() {
        return 1;
      }
    }
    const app = await create({
      imports: [
        CacheModule.forRootAsync({ storages: { other: { useFactory: () => new DefaultStorage() } } }),
      ],
      providers: [Service],
    });

    await rejects(app.init(), (error: Error) => {
      equal(
        error.message,
        `Storage "${name}" is used by Cache() but not provided to CacheModule.forRootAsync.`
      );
      return true;
    });
  });
});
