# Storage provided by CacheModule

## Intent

`Cache({ storage })` runs when the decorators' file is imported, so the storage has to exist before Nest does anything: a Redis client built at the top of a module, from `process.env`, outside DI. That rules out settings that arrive through DI or asynchronously (`ConfigService`, a secrets manager), swapping the storage in tests with `overrideProvider`, and a switch that turns caching off. Every Nest application meets this the day it adds the library.

## Goals

- A storage built by a Nest factory, with injected dependencies, plugged into decorators that were built at import time.
- Tests replace it with `overrideProvider`.
- A factory can turn caching off.
- 2.0 usage is unchanged: `Cache()` (memory) and `Cache({ storage: object })` behave as before.

## Non-goals

- Closing the storage's client: the provider that built it owns it.
- A different storage per application in one process at the same time (see Limits).

## Approaches

- **A. `CacheModule.forRootAsync` with named storages (chosen).** The Nest shape (TypeORM, Throttler); settings, test replacement and the off switch all go through DI.
- **B. A storage getter** `Cache({ storage: () => holder.current })`: smallest change, but the user still wires DI.
- **C. A `DeferredStorage` to plug by hand**: explicit, but DI wiring and test replacement stay user code.

A is built on C's idea internally: a placeholder storage per name, which the module plugs.

## Design

### Declaring

```ts
const cache = Cache({ storage: "main" }); // a name: provided by CacheModule.forRootAsync
```

`Cache({ storage: name })` takes a string. Each name is one placeholder storage per process; every `Cache()` with that name shares it, and so its engine, keys and persistent keys. `Cache()` without a storage keeps meaning the in-memory default.

### Providing

```ts
CacheModule.forRootAsync({
  imports: [ConfigModule],
  inject: [ConfigService],
  useFactory: (config: ConfigService) => new RedisStorage(config.get("REDIS_URL")),
}); // name "default"

CacheModule.forRootAsync({
  imports: [ConfigModule],
  storages: {
    main: { inject: [ConfigService], useFactory: (c: ConfigService) => new RedisStorage(c.get("REDIS_URL")) },
    local: { useFactory: () => new DefaultStorage() },
  },
});
```

- Each storage is a provider under `cacheStorageToken(name)` (exported), so a test writes `.overrideProvider(cacheStorageToken("main")).useValue(new DefaultStorage())`.
- The factory may return `null`: caching is off for that name. Methods run as if undecorated, busts do nothing, and nothing is logged.
- The module is not global, like the plain `CacheModule`, which stays usable as before for storage objects; it exports nothing, so nothing needs it to be.

### Lifecycle

- The storages are plugged when `CacheService` is constructed (its constructor injects them), which is before any `onApplicationBootstrap`, so persistent fills at startup use the provided storage.
- They are unplugged in `onApplicationShutdown`, after the server has stopped, so busts made while it drains are not lost. Each application's plug is stacked: when one of two applications closes, the other's storage is used again.
- At bootstrap, a name used by a `Cache()` but not provided by any `forRootAsync` fails startup: `Storage "mian" is used by Cache() but not provided to CacheModule.forRootAsync.`

### Before a storage is plugged (decided: pass through with a warning)

A call on a name that is not plugged (in another provider's `onModuleInit`, in a unit test that builds the service with `new`, in a script without the module) runs the original method and stores nothing; a bust does nothing. A warning is logged once per key: `Key "user" uses storage "main", which is not provided yet. The original method was called without caching.` A persistent read calls the original; persistent fills and refreshes are skipped.

Memory as a stand-in was rejected: a bust done in memory would not reach the real storage once plugged, leaving stale data. An error was rejected: unit tests would all need a storage.

## My calls (marked for review)

- Names, with `"default"` for the single-storage form.
- `null` from a factory turns caching off silently.
- A name used but not provided fails startup: it is a typo, not a choice.
- Plugged at construction, unplugged at destroy. With several applications alive in one process (parallel e2e), the one constructed last is the storage in use; this goes in the README's Limits.

## Compatibility

Additive. `Cache()`, `Cache({ storage: object })` and `imports: [CacheModule]` are unchanged.

## Tests

- A named storage provided by `forRootAsync` with an injected dependency is used by decorators built before the module.
- `overrideProvider(cacheStorageToken(name))` replaces it.
- A factory returning `null` runs the original every time, busts do nothing, no log.
- Before plugging: the original runs, nothing is stored, one warning per key; a bust does nothing.
- After the application closes, calls pass through again.
- A name used but not provided fails startup with the message.
- A required persistent key on a provided storage is filled at startup from it.
