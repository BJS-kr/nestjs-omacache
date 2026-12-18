# NestJS-Omacache

<p align="center"> 
<img src="https://raw.githubusercontent.com/BJS-kr/nestjs-omacache/main/docs/logo.webp" alt="omacache_logo" width="350" align="center"/>
<br/>
<em align="center">Logo by a talented designer, <a href="mailto:kdh0178@gmail.com">kdh0178@gmail.com</a></em>
</p>

A cache decorator factory for NestJS. It remembers the results of controller and service methods in a storage you provide.

```bash
npm install nestjs-omacache
```

Upgrading from 1.x? Read [MIGRATION.md](./MIGRATION.md). Your decorators keep working; your storage needs a small change.

## Motivation

`@nestjs/cache-manager` caches through an interceptor, so it only works on controllers and only on whole responses. This package wraps the method itself.

1. It works on controllers and on services (any `@Injectable`).
2. A value can be filled when the application starts, refreshed on an interval, and required for startup (persistent cache).
3. A write can bust the caches that depend on it, across several keys at once.
4. It keeps working when the storage does not: a storage failure is a cache miss and a log line, never a failed request.

## Requirements

| | |
|---|---|
| NestJS | 10, 11 or 12 |
| Node.js | 20 or later (NestJS 12 itself needs 20.19 or later) |
| TypeScript | 5.0 or later, with `experimentalDecorators: true` |

The compile-time checks on declared keys hold under `strict` and under Nest's default tsconfig (`strict` off, `strictNullChecks: false`).

## Usage

### Import CacheModule

```typescript
// root module
import { CacheModule } from "nestjs-omacache";

@Module({
  imports: [CacheModule],
})
export class AppModule {}
```

`CacheModule` is imported once, anywhere, and covers the whole application. It fills persistent caches at startup, enforces `required`, and stops refresh timers at shutdown. Without it, temporal caches and busts work the same, and persistent caches are filled on their first call.

### Build your decorators

```typescript
// cache.ts
import { Cache, MINUTE } from "nestjs-omacache";

// Without a storage, an in-memory LRU is used (10,000 values by default).
const cache = Cache();
// With a storage built by Nest: Cache({ storage: "default" }). See "A storage built by Nest" below.
// With your own object: Cache({ storage: new RedisStorage(client) }). See "Storage" below.

export const Temporal = cache.temporal({ ttl: 10 * MINUTE }); // default ttl, optional
export const Persistent = cache.persistent();
export const Bust = cache.bust();
```

Each builder takes defaults; an option given on a decorator overrides the default.

| Builder | Defaults | Options on the decorator |
|---|---|---|
| `cache.temporal(defaults?)` | `ttl?` | `key`, `ttl?`, `by?` (declared key) or `paramIndex?` (string key) |
| `cache.persistent(defaults?)` | `required?` | `key`, `refreshInterval?`, `required?` |
| `cache.bust()` | | `key`, `by?` or `all?` (declared key); `paramIndex?`, `bustAllChildren?`, `addition?` (string key) |

`ttl` and `refreshInterval` are in milliseconds; `SECOND`, `MINUTE`, `HOUR`, `DAY` and `WEEK` are exported. A decorated method must return a `Promise`: the compiler rejects a synchronous one.

### Declare a key and its identity

A key is declared once, with the shape of what tells one of its entries from another: its **identity**, a tuple type.

```typescript
// cache.ts, after the builders
export const user = cache.key<[id: string]>("user");
export const feed = cache.key<[userId: string, page: number]>("feed");
export const config = cache.key("config"); // no identity: one entry
```

Every decorator and every direct bust of a declared key is checked against that shape at compile time. A read and a bust that identify entries differently do not compile, instead of silently missing each other.

- An identity has a fixed length and no optional or rest elements. A value that may be absent is written `T | undefined` and passed explicitly.
- A key belongs to the storage, not to the `Cache()` call. Two `Cache({ storage })` calls on the same storage share their keys, so a key can be used with the decorators of either.
- Declaring one name twice on one storage throws `Key "<name>" is already declared on this storage.`. Using a key with the decorators of a `Cache()` on another storage throws `Key "<name>" was declared on another storage.`.

### Use them anywhere

```typescript
import { Controller, Get, Param, ParseIntPipe, Query } from "@nestjs/common";
import { HOUR } from "nestjs-omacache";
import { Bust, Persistent, Temporal, config, feed, user } from "./cache";

@Controller()
class AppController {
  // Persistent: one value, filled at startup, kept until it is refreshed or busted.
  @Get("/config")
  @Persistent({ key: config, refreshInterval: 3 * HOUR })
  async loadConfig() {
    return this.db.loadConfig();
  }

  // The parameters are the identity: one entry per id.
  @Get("/users/:id")
  @Temporal({ key: user })
  async findUser(@Param("id") id: string) {
    return this.db.findUser(id);
  }

  // A parameter that does not identify the entry: `by` says which values do.
  @Get("/feed")
  @Temporal({ key: feed, by: (userId: string, page: number) => [userId, page] })
  async feed(
    @Query("userId") userId: string,
    @Query("page", ParseIntPipe) page: number,
    @Query("fresh") fresh: boolean
  ) {
    return this.db.loadFeed(userId, page, fresh);
  }
}
```

The order of the cache decorator and the route decorator does not matter.

The compiler checks the parameter types a method declares; on a controller, pipes must produce those types at runtime. Without `ParseIntPipe`, `page` arrives as the string `"2"`, and `"2"` and `2` are different entries: `feed.bust("u", 2)` would miss the one the read stored.

The three forms of a decorator on a declared key:

| Form | Allowed on | Identity of the call |
|---|---|---|
| `{ key }` | a method whose parameters are exactly the identity | the call's arguments |
| `{ key, by }` | a method whose arguments `by` accepts, where `by` returns the identity | `by(...args)` |
| `{ key, all: true }` (`@Bust` only) | any async method | none: every entry of the key |

- `{ key }` takes as many arguments as the method declares parameters, as read from the `design:paramtypes` metadata of `emitDecoratorMetadata` (on in Nest projects), so arguments a framework adds after them, such as the context of a microservice handler, are not part of the identity; without that metadata, every argument passed is. A method with a rest parameter (`find(...args: [org: string, id: string])`) needs `by`: `{ key }` alone throws when the class is defined, since the metadata counts the rest parameter as one.
- `by` is called with the method's arguments. It can read anything else in scope, such as a request context. For a bust it runs before the method, so a `by` that throws stops the call before the write. What it returns is checked against the identity, length included: for `[id: string]`, `[dto.id, dto.page]` and `dtos.map((d) => d.id)` do not compile. At runtime its result must be an array, or a `TypeError` naming the key is thrown.
- `by` parameters need type annotations. An unannotated one is `unknown`, so `by: (dto) => [dto.id]` does not compile; write `by: (dto: RenameDto) => [dto.id]`. An explicit `any` opts out of the check.
- `@Persistent` accepts only a key without an identity, on a method without parameters.
- `paramIndex`, `bustAllChildren` and `addition` are not accepted with a declared key.

### Temporal cache

Entries are kept for `ttl` milliseconds and recomputed on the next call after that. `ttl` must come from the decorator or from the default of `temporal()`; the compiler requires it where there is no default.

Concurrent calls for the same entry in one process share one execution: if 100 requests miss at the same moment, the method runs once and all of them receive its result (or its error, which is not cached).

Sharing lasts as long as the `deadline`, 30 seconds unless the decorator or the default of `temporal()` says otherwise. A computation that runs longer, such as one stuck on a call that never answers, is no longer joined: the next caller runs the method again, and callers after it share that run. Callers already waiting keep waiting, as they would without the cache, and the late result is not stored. A warning is logged: `Key "user" has been computing for longer than its deadline. New callers compute again; callers already waiting keep waiting.` For a method that is slow on purpose, raise `deadline`; `Infinity` shares for as long as it runs.

```typescript
@Temporal({ key: "monthly_report", ttl: HOUR, deadline: 5 * MINUTE })
async monthlyReport() { ... }
```

`null` and `undefined` results are cached like any other.

### Persistent cache

One value per key, on a method without parameters.

```typescript
export const Persistent = cache.persistent({ required: true });
export const config = cache.key("config");
export const banner = cache.key("banner");

@Injectable()
class ConfigService {
  // The application does not start until this is filled.
  @Persistent({ key: config, refreshInterval: 3 * HOUR })
  async config() { ... }

  // Overrides the default: filled in the background at startup.
  @Persistent({ key: banner, required: false })
  async banner() { ... }
}
```

- **Startup.** `CacheModule` runs every persistent method once the application has bootstrapped. The value is always computed anew, even when the storage still holds one from before a deploy.
- **`required: true`.** Startup waits for the fill. If the method throws or the storage fails, startup fails with `Failed to fill required key "config" at startup.` and the original error as `cause`. Use it for values the application must not serve requests without.
- **`required: false`** (the default). The fill is not waited for. If it fails, that is logged and the first call fills it.
- **`refreshInterval`.** The value is recomputed on that interval. If a refresh fails, that is logged and the previous value keeps being served. Timers do not keep the process alive and are cleared when the application closes.
- **`deadline`** (30 seconds unless set on the decorator or as a default of `persistent()`). A fill that runs longer is abandoned, with the same warning as a temporal cache: the next refresh starts a new one, callers that find no value compute it themselves instead of waiting, and whatever the abandoned fill returns later is not stored. A `required` fill that has not finished within its deadline fails startup, with `It did not finish within its deadline of 30000ms.` as the `cause`.
- A persistent key can be declared once per storage. A second declaration throws when the class is defined.
- A required key on a request-scoped or transient provider fails startup: there is no instance to fill it from.
- Providers of a lazy-loaded module are not known at startup. Their persistent caches are filled on the first call, and `required` is not enforced for them.

### Cache busting

A bust discards cached results because the data behind them changed. Put it on the method that changes the data, with the same key.

```typescript
@Controller()
class UserController {
  // Busts the entry of the user that `dto` names.
  @Put("/users")
  @Bust({ key: user, by: (dto: RenameDto) => [dto.id] })
  async rename(@Body() dto: RenameDto) { ... }

  // Busts every entry of the key.
  @Post("/users/reindex")
  @Bust({ key: user, all: true })
  async reindex() { ... }
}
```

The compiler checks the bust against the key. `@Bust({ key: user })` on `rename(id: number)` does not compile, because the identity of `user` is `[id: string]`.

The bust happens **after** the method has finished, whether it returned or threw, and is complete when the call returns. A request that follows the write reads the new data.

Busting a persistent key recomputes it right away, in the background. Readers that arrive meanwhile wait for the new value instead of computing it themselves. The bust can be on any class that uses the same storage.

#### Stacking busts

A method that changes the data of several keys carries one `@Bust` for each. Each `by` has its own parameter and result types, and each sees the method's own arguments.

```typescript
@Put("/users")
@Bust({ key: user, by: (dto: RenameDto) => [dto.id] })
@Bust({ key: feed, all: true })
async rename(@Body() dto: RenameDto) { ... }
```

#### Direct busts

A key can be busted from code, outside a decorator: from a queue consumer, a webhook, a script.

```typescript
await user.bust("42"); // one entry
await user.bustAll();  // every entry of the key
await config.bust();   // a persistent key: busted and refilled, as by a decorator
```

Both resolve once the bust has been attempted. A direct bust never rejects because the storage failed: the failure is logged as a decorator bust failure is. A value that cannot be identified rejects with a `TypeError`.

If a read of the same entry is in flight, its result is not stored: it predates the bust.

### Same entries as string keys

A declared key named `"user"` with identity `[a, b]` addresses exactly the entries that a string key `"user"` with `paramIndex` selecting `a, b` addresses. The stored names and values do not change, so a codebase can move over one decorator at a time: `@Temporal({ key: user })` and `@Bust({ key: "user", paramIndex: [0] })` meet.

### Partial caching

Because the method is wrapped, not the route, a route can mix cached and uncached work.

```typescript
export const a = cache.key("a");
export const c = cache.key("c");

@Injectable()
class SomeService {
  @Temporal({ key: a })
  async taskA() { ... } // 1 second when it runs

  async taskB() { ... } // 1 second, not cacheable

  @Temporal({ key: c })
  async taskC() { ... } // 1 second when it runs
}

@Controller()
class SomeController {
  constructor(private readonly someService: SomeService) {}

  // 3 seconds on the first request, 1 second afterwards
  @Get()
  async route() {
    await this.someService.taskA();
    await this.someService.taskB();
    await this.someService.taskC();
  }
}
```

## String keys

A key does not have to be declared. A string `key` with `paramIndex` is the 2.0 form and stays supported.

```typescript
@Controller()
class UserController {
  // One entry per distinct combination of id and q2. q1 does not take part.
  @Get("/users/:id")
  @Temporal({ key: "user", paramIndex: [0, 2] })
  async user(@Param("id") id: string, @Query("q1") q1: string, @Query("q2") q2: string) { ... }

  // Busts the entry of this user only.
  @Put("/users/:id")
  @Bust({ key: "user", paramIndex: [0] })
  async rename(@Param("id") id: string, @Body() body: RenameDto) { ... }

  // Busts every entry of the key.
  @Post("/users/reindex")
  @Bust({ key: "user", bustAllChildren: true })
  async reindex() { ... }

  // Busts several keys in one call, each by its own paramIndex.
  @Put("/users/:userId")
  @Bust({
    key: "user",
    paramIndex: [0],
    addition: [{ key: "my_page", paramIndex: [0] }, { key: "friends", bustAllChildren: true }],
  })
  async modifyUser(@Param("userId") userId: string, @Body() body: ModifyUserDto) { ... }
}
```

Nothing checks that a read and a bust of one string key select the same arguments. A bust with an argument of another type than the read's (`find("42")` read, `rename(42)` bust) misses the entry, and the data stays stale until its ttl. Declared keys exist to catch that.

A string-key `@Temporal` without `paramIndex` keeps one entry for every call, whatever the arguments. That is what you want for a method whose result does not depend on them; when it does, select the arguments with `paramIndex` or declare the key with its identity.

## How arguments identify an entry

The identity of a declared key, or the arguments selected by `paramIndex`, are written as text, and that text is part of the entry's name.

- Two calls share an entry exactly when those arguments are equal by value. Property order in objects does not matter; `{ page: 1, q: undefined }` and `{ page: 1 }` are the same.
- `Date`, `Map`, `Set`, `BigInt`, `NaN`, `undefined`, typed arrays and anything with a `toJSON` (a Mongo `ObjectId`, a `Buffer`) are told apart correctly. `"1"` and `1` are different entries.
- A value that cannot be identified throws a `TypeError` naming the key and the position. That is a function, a symbol or a circular structure anywhere inside the argument, and a built-in that keeps its state out of its properties: `Error`, `Promise`, `Headers`, `Blob`, `Request` and the like. For a bust this is checked before the method runs.
- A class of your own that keeps all its state in `#private` fields looks empty, and so do all its instances. Give it a `toJSON` if you use it as an argument.

> **Per-user data.** A cache does not know who is asking. If a method returns data that depends on the user, something that identifies the user **must** be in the identity of its key: `cache.key<[userId: string, page: number]>("feed")`. Otherwise the first user's result is served to everyone. With a string key, the user must be among the arguments in `paramIndex`.

## Storage

A storage is three methods. Each may return a promise.

```typescript
export interface ICacheStorage {
  get(key: string): unknown;                              // null or undefined = not stored
  set(key: string, value: unknown, ttl?: number): unknown; // ttl in ms; absent = no expiry
  delete(key: string): unknown;
}
```

- It must give back what was stored, at least as well as a JSON round trip does.
- Calls must take effect in the order they were made. A result is stored without being waited for, and a bust of the same entry can follow at once: a client that may reorder commands (a connection pool, an HTTP API) could apply the delete first and leave the old result in place until its `ttl`. One connection, as in the examples below, keeps the order.
- **Every call must settle in a time your application can afford.** The library treats a storage call that throws or rejects as a cache miss, but it puts no deadline of its own on a call: one that never settles stalls the request waiting on it. Give your client a command timeout and turn off its offline queue, as the examples below do.

### A storage built by Nest

Decorators are built when their file is imported, before Nest has created anything. To build the storage with Nest's dependency injection (settings from `ConfigService`, a client from another module), give `Cache()` a name and let `CacheModule.forRootAsync` provide it:

```typescript
// cache.ts
const cache = Cache({ storage: "default" });

// app.module.ts
@Module({
  imports: [
    CacheModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      // IoredisStorage and these client options are shown under "Redis with ioredis" below
      useFactory: (config: ConfigService) =>
        new IoredisStorage(
          new Redis(config.get("REDIS_URL"), {
            commandTimeout: 500,
            enableOfflineQueue: false,
            maxRetriesPerRequest: 1,
          })
        ),
    }),
  ],
})
export class AppModule {}
```

- Several storages: `CacheModule.forRootAsync({ imports, storages: { main: { inject, useFactory }, local: { useFactory } } })`, with `Cache({ storage: "main" })` and so on. `useFactory` alone provides the storage named `"default"`.
- Tests replace a storage like any provider: `.overrideProvider(cacheStorageToken("main")).useValue(new DefaultStorage())`. `cacheStorageToken()` is the token of `"default"`.
- A factory that returns `null` turns caching off for that name: methods run as if undecorated, busts do nothing, nothing is logged. `useFactory: (config) => (config.get("CACHE") === "off" ? null : new IoredisStorage(...))`.
- The storage is plugged in when `CacheModule` is created, before any persistent fill, and taken out last when the application closes, after its server has stopped taking requests, so busts made while it drains still reach the storage. Close its client in `onApplicationShutdown` or later; closing it stays with whoever created it.
- Until a name is provided, as in a unit test that creates a service with `new` or in another provider's `onModuleInit`, its methods run without caching, busts do nothing, and a warning is logged, at most once per 10 seconds per key: `Key "user" uses storage "main", which is not provided yet. The original method was called without caching.` (for a bust: `The bust was skipped.`)
- A name used by a decorator in the application but provided by no `forRootAsync` fails startup: `Storage "mian" is used by Cache() but not provided to CacheModule.forRootAsync.`
- `forRootAsync` goes in the root module. Feature modules that already import `CacheModule` can keep doing so.

### In memory

`Cache()` uses `new DefaultStorage()`, an LRU of 10,000 values on [`lru-cache`](https://github.com/isaacs/node-lru-cache). Pass `new DefaultStorage(max)` for another size. Entries live in the process: each instance of your application has its own.

### Redis with `ioredis`

```typescript
import Redis from "ioredis";
import { Cache, ICacheStorage } from "nestjs-omacache";

const client = new Redis(process.env.REDIS_URL, {
  // reject a command the server has not answered in time
  commandTimeout: 500,
  // reject right away while disconnected instead of queueing
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
});

class IoredisStorage implements ICacheStorage {
  constructor(private readonly client: Redis) {}

  async get(key: string) {
    const json = await this.client.get(key);
    return json === null ? undefined : JSON.parse(json);
  }

  async set(key: string, value: unknown, ttl?: number) {
    const json = JSON.stringify(value);
    if (ttl) {
      await this.client.set(key, json, "PX", Math.ceil(ttl));
    } else {
      await this.client.set(key, json);
    }
  }

  async delete(key: string) {
    await this.client.del(key);
  }
}

export const cache = Cache({ storage: new IoredisStorage(client) });
```

### Redis with `redis` (node-redis)

```typescript
import { createClient } from "redis";
import { Cache, ICacheStorage } from "nestjs-omacache";

const client = createClient({
  url: process.env.REDIS_URL,
  // reject right away while reconnecting instead of queueing
  disableOfflineQueue: true,
  // reject a command the server has not answered in time
  commandOptions: { timeout: 500, rejectInFlight: true },
  socket: { connectTimeout: 1000 },
});
// without a listener, a connection error ends the process
client.on("error", () => {});
// Connect before the application starts, for example in main.ts:
//   await client.connect();

class NodeRedisStorage implements ICacheStorage {
  constructor(private readonly redis: typeof client) {}

  async get(key: string) {
    const json = await this.redis.get(key);
    return typeof json === "string" ? JSON.parse(json) : undefined;
  }

  async set(key: string, value: unknown, ttl?: number) {
    const json = JSON.stringify(value);
    if (ttl) {
      await this.redis.set(key, json, { PX: Math.ceil(ttl) });
    } else {
      await this.redis.set(key, json);
    }
  }

  async delete(key: string) {
    await this.redis.del(key);
  }
}

export const cache = Cache({ storage: new NodeRedisStorage(client) });
```

Both storages are in [`examples/`](./examples) and are the ones the test suite runs against a real Redis.

### What is stored

| | Storage key | Value | ttl |
|---|---|---|---|
| Generation token of a key | `omacache:g:<key>` | a random token | none |
| Entry | `omacache:e:<key>`, plus `:<arguments>` when it depends on arguments | `{ v: <result>, g: <token> }` | temporal: `ttl`; persistent: none |

An entry is a hit only while its `g` is the key's current token. Busting every entry of a key replaces the token, in one storage call however many entries there are; the old entries are never read again and expire by their `ttl`. A hit costs two storage calls, made at the same time.

## When the storage fails

The request is served by the original method and a line is logged through Nest's `Logger`, context `Omacache`, with the causing error's stack.

| What failed | What happens | Log |
|---|---|---|
| reading | the method runs; its result is not stored | `Failed to read key "user" from the storage. The original method was called instead.` |
| storing | the result is returned normally | `Failed to store an entry of key "user". The next call may run the original method again.` |
| a bust (decorator or direct) | the write's result is returned normally; a direct bust resolves | `Failed to bust key "user". Its entries may be served stale until their ttl ends.` |
| a bust of a persistent key | the write's result is returned normally; the refill is still tried | `Failed to bust key "config". Its entries may be served stale until it is refreshed or busted again.` |
| a refresh | the previous value is kept | `Failed to refresh key "config". The previous value is still served.` |
| a fill at startup, not required | filled on the next call | `Failed to fill key "config" at startup. It may be filled on the next call.` |
| a refill after a bust | filled on the next call | `Failed to refill key "config" after a bust. It may be filled on the next call.` |

While a storage is down the same failure repeats on every call, so repeats of one failure on one key are logged once per 10 seconds; the next line says how many were skipped. A failed bust is always logged, since it can leave stale data behind.

The only storage failure that is not swallowed is a `required` fill at startup.

One more line is a warning, not a failure: `Key "config" is required, but CacheModule is not imported. It was not filled at startup.` It is logged once, on the first call of a `required` key in a process that has no `CacheModule`.

## Limits

- **Results from a serializing storage are JSON.** A `Date` comes back as a string, a class instance as a plain object, a `Map` as `{}`. Return plain data from cached methods, or convert in your storage.
- **The default storage hands out the same object every time.** Mutating a cached result mutates the cache.
- **Sharing one execution and waiting for a refill happen per process.** Two instances of your application that miss at the same moment each run the method once. A call that joins a computation its own process began before another process's bust receives that result once; it is never stored.
- **Busting a single entry across processes.** Deleting one entry cannot stop another process from storing a value it began computing before the bust; that value lives at most one `ttl`. Busting a whole key (`all: true`, `bustAll()` or `bustAllChildren`) and busting a persistent key do not have this gap.
- **Busting a persistent key from an application that does not declare it.** That process cannot know the key is persistent, so it deletes the entry instead of starting a new generation. A fill under way in a declaring process at that moment can store the old value, and a persistent value has no `ttl`: it stays until the next refresh or bust. Instances of one application all declare the same keys, so this only concerns a second application on the same storage. There, bust the key with `all: true` (or `bustAllChildren: true` on a string key).
- **Storing is not waited for.** The call that computed a result returns it before the storage has confirmed the store.
- **`refreshInterval` and a finite `deadline` are at most 2,147,483,647 ms** (about 24 days), the longest a Node.js timer can be.
- **A deadline does not stop the method.** A promise cannot be cancelled: a computation past its deadline keeps running, and so does whatever it holds (a connection, a query). Bound the calls your method makes with their own timeouts.
- **A storage name is one storage per process.** Two applications alive in one process (parallel e2e tests) that both provide `"main"` share it: the one created last is used, and when it closes the other's is used again. They also share persistent keys: closing either stops the refreshes of both.
- **Decorators are the legacy TypeScript ones** (`experimentalDecorators`), like NestJS's own.

## Deprecated: `kind` among the options

The 1.x form still works and is removed in 3.0:

```typescript
const cache = Cache();

@cache({ kind: "temporal", key: "user", ttl: 10 * MINUTE, paramIndex: [0] })
@cache({ kind: "persistent", key: "config", refreshIntervalSec: 60 * 60 })
@cache({ kind: "bust", key: "user", paramIndex: [0] })
```

It runs on the same implementation as the builders, with 1.x's loose typing. See [MIGRATION.md](./MIGRATION.md).

## Development

```bash
npm test             # in-memory storage
npm run redis:up     # Redis in Docker, on port 6390
npm run test:redis   # the same suite against ioredis and node-redis too, plus the Redis-only tests
```

## License

[MIT](./LICENSE)
