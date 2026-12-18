import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal, ok, rejects } from "node:assert/strict";
import request from "supertest";
import {
  Body,
  Controller,
  Get,
  INestApplication,
  Injectable,
  ModuleMetadata,
  OnModuleInit,
  Param,
  Post,
  Put,
  Scope,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Cache } from "../cache";
import { CacheModule } from "../cache.module";
import { failureMessage } from "../logger";
import { FlakyStorage } from "./support/flaky-storage";
import { RecordedLogs, recordLogs } from "./support/recording-logger";
import { storageFixtures, withStorage } from "./support/storages";
import { sleep } from "./support/util";

const MINUTE = 60_000;

const unhandled: unknown[] = [];
process.on("unhandledRejection", (reason) => unhandled.push(reason));

let logs: RecordedLogs;
let apps: INestApplication[];
beforeEach(() => {
  logs = recordLogs();
  apps = [];
});
afterEach(async () => {
  await Promise.all(apps.map((app) => app.close().catch(() => {})));
  logs.restore();
  await sleep(20);
  deepEqual(unhandled, [], "a promise rejected without anyone handling it");
});

/** An application with `CacheModule`, not yet initialized. */
const create = async (metadata: ModuleMetadata): Promise<INestApplication> => {
  const moduleRef = await Test.createTestingModule({
    ...metadata,
    imports: [CacheModule, ...(metadata.imports ?? [])],
  })
    .setLogger(logs.sink)
    .compile();
  const app = moduleRef.createNestApplication();
  apps.push(app);
  return app;
};

for (const fixture of storageFixtures) {
  describe(`CacheModule: ${fixture.name}`, () => {
    it("fills a persistent key at startup, before any request", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent();
        @Injectable()
        class ConfigService {
          calls = 0;
          @Persistent({ key: "config" })
          async load() {
            return { version: ++this.calls };
          }
        }
        @Controller()
        class ConfigController {
          constructor(private readonly config: ConfigService) {}
          @Get("config")
          get() {
            return this.config.load();
          }
        }
        const app = await create({ controllers: [ConfigController], providers: [ConfigService] });
        const service = app.get(ConfigService);

        await app.init();
        await sleep(50); // not required: the fill is not waited for
        equal(service.calls, 1);

        const response = await request(app.getHttpServer()).get("/config").expect(200);
        deepEqual(response.body, { version: 1 });
        equal(service.calls, 1);
      }));

    it("waits for a required key before the application is up", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent({ required: true });
        @Injectable()
        class ConfigService {
          filled = false;
          @Persistent({ key: "config" })
          async load() {
            await sleep(100);
            this.filled = true;
            return "ready";
          }
        }
        const app = await create({ providers: [ConfigService] });

        await app.init();

        equal(app.get(ConfigService).filled, true);
        equal(await app.get(ConfigService).load(), "ready");
        deepEqual(logs.warnings, []);
      }));

    it("fails startup when a required key cannot be computed", () =>
      withStorage(fixture, async (storage) => {
        const Persistent = Cache({ storage }).persistent({ required: true });
        const broken = new Error("config table is missing");
        @Injectable()
        class ConfigService {
          @Persistent({ key: "config" })
          async load(): Promise<string> {
            throw broken;
          }
        }
        const app = await create({ providers: [ConfigService] });

        await rejects(app.init(), (error: Error) => {
          equal(error.message, 'Failed to fill required key "config" at startup.');
          equal(error.cause, broken);
          return true;
        });
      }));
  });
}

describe("CacheModule", () => {
  it("fails startup when a required key cannot be stored", async () => {
    const storage = new FlakyStorage();
    storage.failSet = true;
    const Persistent = Cache({ storage }).persistent();
    @Injectable()
    class ConfigService {
      @Persistent({ key: "config", required: true })
      async load() {
        return "value";
      }
    }
    const app = await create({ providers: [ConfigService] });

    await rejects(app.init(), (error: Error) => {
      equal(error.message, 'Failed to fill required key "config" at startup.');
      equal((error.cause as Error).message, "ECONNRESET (storage down)");
      return true;
    });
  });

  it("fails startup when a required key is not filled within its deadline", async () => {
    const Persistent = Cache().persistent({ required: true });
    @Injectable()
    class ConfigService {
      @Persistent({ key: "config", deadline: 50 })
      async load(): Promise<string> {
        return new Promise(() => {}); // never settles
      }
    }
    const app = await create({ providers: [ConfigService] });

    await rejects(app.init(), (error: Error) => {
      equal(error.message, 'Failed to fill required key "config" at startup.');
      equal((error.cause as Error).message, "It did not finish within its deadline of 50ms.");
      return true;
    });
  });

  it("starts while a key that is not required is still being filled past its deadline", async () => {
    const Persistent = Cache().persistent();
    @Injectable()
    class ConfigService {
      @Persistent({ key: "config", deadline: 50 })
      async load(): Promise<string> {
        return new Promise(() => {}); // never settles
      }
    }
    const app = await create({ providers: [ConfigService] });

    await app.init();
  });

  it("leaves no refresh running after a failed startup", async () => {
    const Persistent = Cache().persistent();
    @Injectable()
    class Service {
      refreshes = 0;
      @Persistent({ key: "rates", refreshInterval: 40 })
      async rates() {
        return ++this.refreshes;
      }
      @Persistent({ key: "config", required: true })
      async config(): Promise<string> {
        throw new Error("config table is missing");
      }
    }
    const app = await create({ providers: [Service] });
    const service = app.get(Service);

    await rejects(app.init());
    await sleep(30);
    const afterFailure = service.refreshes;
    await sleep(150);

    equal(service.refreshes, afterFailure);
  });

  it("starts when a key that is not required cannot be filled, and fills it on the first call", async () => {
    const Persistent = Cache().persistent();
    @Injectable()
    class ConfigService {
      calls = 0;
      @Persistent({ key: "config" })
      async load() {
        if (++this.calls === 1) throw new Error("db not ready yet");
        return "value";
      }
    }
    @Controller()
    class ConfigController {
      constructor(private readonly config: ConfigService) {}
      @Get("config")
      get() {
        return this.config.load();
      }
    }
    const app = await create({ controllers: [ConfigController], providers: [ConfigService] });

    await app.init();
    await sleep(30);
    deepEqual(logs.errors, [failureMessage("fillAtStartup", "config")]);

    const response = await request(app.getHttpServer()).get("/config").expect(200);
    equal(response.text, "value");
    equal(app.get(ConfigService).calls, 2);
  });

  it("fails startup for a required key on a request-scoped provider", async () => {
    const Persistent = Cache().persistent();
    @Injectable({ scope: Scope.REQUEST })
    class PerRequestService {
      @Persistent({ key: "config", required: true })
      async load() {
        return "value";
      }
    }
    const app = await create({ providers: [PerRequestService] });

    await rejects(app.init(), {
      message:
        'Key "config" is required, but its provider is not statically scoped. It cannot be filled at startup.',
    });
  });

  it("fails startup for a required key on a transient provider", async () => {
    const Persistent = Cache().persistent();
    @Injectable({ scope: Scope.TRANSIENT })
    class PerInjectionService {
      @Persistent({ key: "config", required: true })
      async load() {
        return "value";
      }
    }
    const app = await create({ providers: [PerInjectionService] });

    await rejects(app.init(), {
      message:
        'Key "config" is required, but its provider is not statically scoped. It cannot be filled at startup.',
    });
  });

  it("does not fill from the placeholder Nest keeps for a transient provider", async () => {
    const Persistent = Cache().persistent();
    @Injectable()
    class Db {
      async load() {
        return "value";
      }
    }
    @Injectable({ scope: Scope.TRANSIENT })
    class PerInjectionService {
      constructor(private readonly db: Db) {}
      @Persistent({ key: "config", refreshInterval: 40 })
      async load() {
        return this.db.load();
      }
    }
    @Controller()
    class Routes {
      constructor(private readonly service: PerInjectionService) {}
      @Get("config")
      get() {
        return this.service.load();
      }
    }
    const app = await create({ controllers: [Routes], providers: [Db, PerInjectionService] });

    await app.init();
    await sleep(100);
    deepEqual(logs.errors, []);

    equal((await request(app.getHttpServer()).get("/config").expect(200)).text, "value");
    await sleep(100); // refreshes now run on the real instance
    deepEqual(logs.errors, []);
  });

  it("does not warn about a missing module when a required key is read before bootstrap", async () => {
    const Persistent = Cache().persistent({ required: true });
    @Injectable()
    class ConfigService {
      calls = 0;
      @Persistent({ key: "config" })
      async load() {
        return ++this.calls;
      }
    }
    @Injectable()
    class EarlyReader implements OnModuleInit {
      seen?: number;
      constructor(private readonly config: ConfigService) {}
      async onModuleInit() {
        this.seen = await this.config.load();
      }
    }
    const app = await create({ providers: [ConfigService, EarlyReader] });

    await app.init();

    equal(app.get(EarlyReader).seen, 1);
    deepEqual(logs.warnings, []);
  });

  it("fills a key once when its provider is also registered under another token", async () => {
    const Persistent = Cache().persistent({ required: true });
    @Injectable()
    class ConfigService {
      calls = 0;
      @Persistent({ key: "config" })
      async load() {
        return ++this.calls;
      }
    }
    const app = await create({
      providers: [ConfigService, { provide: "CONFIG", useExisting: ConfigService }],
    });

    await app.init();

    equal(app.get(ConfigService).calls, 1);
  });

  it("stops refreshing when the application closes", async () => {
    const Persistent = Cache().persistent();
    @Injectable()
    class RatesService {
      calls = 0;
      @Persistent({ key: "rates", refreshInterval: 40 })
      async load() {
        return ++this.calls;
      }
    }
    const app = await create({ providers: [RatesService] });
    const service = app.get(RatesService);
    await app.init();
    await sleep(130);
    ok(service.calls >= 3, `expected refreshes before closing, the original ran ${service.calls} times`);

    await app.close();
    await sleep(30);
    const afterClose = service.calls;
    await sleep(150);

    equal(service.calls, afterClose);
    deepEqual(logs.errors, []);
  });

  it("fills from each application's own instance when applications follow one another", async () => {
    const Persistent = Cache().persistent({ required: true });
    let created = 0;
    @Injectable()
    class ConfigService {
      readonly id = ++created;
      @Persistent({ key: "config" })
      async load() {
        return `from instance ${this.id}`;
      }
    }
    @Controller()
    class ConfigController {
      constructor(private readonly config: ConfigService) {}
      @Get("config")
      get() {
        return this.config.load();
      }
    }
    const metadata = { controllers: [ConfigController], providers: [ConfigService] };

    const first = await create(metadata);
    await first.init();
    equal((await request(first.getHttpServer()).get("/config")).text, "from instance 1");
    await first.close();

    const second = await create(metadata);
    await second.init();
    equal((await request(second.getHttpServer()).get("/config")).text, "from instance 2");
  });

  it("works above and below the route decorator", async () => {
    const Temporal = Cache().temporal({ ttl: MINUTE });
    let calls = 0;
    @Controller()
    class Routes {
      @Temporal({ key: "above" })
      @Get("above")
      async above() {
        return { calls: ++calls };
      }

      @Get("below")
      @Temporal({ key: "below" })
      async below() {
        return { calls: ++calls };
      }
    }
    const app = await create({ controllers: [Routes] });
    await app.init();
    const http = request(app.getHttpServer());

    deepEqual((await http.get("/above").expect(200)).body, { calls: 1 });
    deepEqual((await http.get("/above").expect(200)).body, { calls: 1 });
    deepEqual((await http.get("/below").expect(200)).body, { calls: 2 });
    deepEqual((await http.get("/below").expect(200)).body, { calls: 2 });
  });

  it("reads and busts a declared key through controllers", async () => {
    const cache = Cache();
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Bust = cache.bust();
    const user = cache.key<[id: string]>("user");
    const names: Record<string, string> = { "1": "old" };
    @Controller("users")
    class Reads {
      @Get(":id")
      @Temporal({ key: user })
      async find(@Param("id") id: string) {
        return { name: names[id] };
      }
    }
    @Controller("users")
    class Writes {
      @Put(":id")
      @Bust({ key: user, by: (id: string) => [id] })
      async rename(@Param("id") id: string, @Body() body: { name: string }) {
        names[id] = body.name;
      }
    }
    const app = await create({ controllers: [Reads, Writes] });
    await app.init();
    const http = request(app.getHttpServer());

    deepEqual((await http.get("/users/1").expect(200)).body, { name: "old" });
    names["1"] = "changed behind the cache";
    deepEqual((await http.get("/users/1").expect(200)).body, { name: "old" });
    await http.put("/users/1").send({ name: "new" }).expect(200);
    deepEqual((await http.get("/users/1").expect(200)).body, { name: "new" });
  });

  it("caches each service method on its own", async () => {
    const Temporal = Cache().temporal({ ttl: MINUTE });
    const ran = { users: 0, posts: 0, clock: 0 };
    @Injectable()
    class Service {
      @Temporal({ key: "users" })
      async users() {
        return ++ran.users;
      }
      @Temporal({ key: "posts" })
      async posts() {
        return ++ran.posts;
      }
      async clock() {
        return ++ran.clock;
      }
    }
    @Controller()
    class Routes {
      constructor(private readonly service: Service) {}
      @Get("page")
      async page() {
        return {
          users: await this.service.users(),
          posts: await this.service.posts(),
          clock: await this.service.clock(),
        };
      }
    }
    const app = await create({ controllers: [Routes], providers: [Service] });
    await app.init();
    const http = request(app.getHttpServer());

    deepEqual((await http.get("/page")).body, { users: 1, posts: 1, clock: 1 });
    deepEqual((await http.get("/page")).body, { users: 1, posts: 1, clock: 2 });
    deepEqual(ran, { users: 1, posts: 1, clock: 2 });
  });

  it("serves the post-write value to a request right after a bust route", async () => {
    const cache = Cache();
    const Temporal = cache.temporal({ ttl: MINUTE });
    const Persistent = cache.persistent();
    const Bust = cache.bust();
    const db = { name: "old", theme: "light" };
    @Controller()
    class Routes {
      @Get("name")
      @Temporal({ key: "name" })
      async name() {
        return db.name;
      }
      @Get("theme")
      @Persistent({ key: "theme" })
      async theme() {
        return db.theme;
      }
      @Post("rename")
      @Bust({ key: "name", addition: [{ key: "theme" }] })
      async rename() {
        db.name = "new";
        db.theme = "dark";
      }
    }
    const app = await create({ controllers: [Routes] });
    await app.init();
    const http = request(app.getHttpServer());
    equal((await http.get("/name")).text, "old");
    equal((await http.get("/theme")).text, "light");

    await http.post("/rename").expect(201);

    equal((await http.get("/name")).text, "new");
    equal((await http.get("/theme")).text, "dark");
  });
});
