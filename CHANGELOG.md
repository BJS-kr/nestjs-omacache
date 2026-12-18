# Changelog

## 2.1.0 - 2026-12-17

Upgrade notes: [MIGRATION.md](./MIGRATION.md#from-20-to-21).

### Added

- Declared keys: `cache.key<Identity>(name)` declares a key once with the shape of what identifies its entries. `temporal`, `persistent` and `bust` accept it as `key`, and the compiler checks every read and bust against the identity. A declared key and a string key of the same name address the same entries.
- `by` on a declared key: a function from the method's arguments to the identity, for a value inside an argument or outside the arguments. Its parameters need type annotations, and what it returns must be the identity: the same element types and the same length. `by` or `all` with a string key throws when the class is defined.
- `{ key }` without `by` identifies a call by as many arguments as the method declares parameters (`design:paramtypes`, emitted under `emitDecoratorMetadata`), so a context a framework passes after them is not part of the entry; without that metadata, by every argument. On a method with a rest parameter, `{ key }` without `by` throws when the class is defined.
- `@Bust({ key, all: true })` busts every entry of a declared key. Stacked `@Bust` decorators bust several keys, each by its own `by`.
- Direct busts: `key.bust(...identity)` and `key.bustAll()`. They never reject because the storage failed (the failure is logged); a value that cannot be identified rejects with a `TypeError`.
- Declared keys are registered per storage: declaring a name twice on one storage throws, and so does using a key with a `Cache()` on another storage.
- Exported types: `Key`, `Identity`, `BustOptions`, `BustTarget`, `TemporalDecorator`, `PersistentDecorator`, `BustDecorator`, `AsyncMethodDecorator`, `NoArgsAsyncMethodDecorator`, `DecoratorByArguments`, `DecoratorByParameters`, `DecoratorByReturn` and the options and defaults types.
- `deadline` on `@Temporal` and `@Persistent`, and as a default of `temporal()` and `persistent()`: how long callers share one computation of an entry. A computation that runs longer is no longer joined, so a method that never settles holds only the calls already waiting on it, not its key until the process restarts. A persistent fill past its deadline is abandoned: refreshes go on and readers do not wait on it. A warning is logged, at most once per 10 seconds per key. 30 seconds by default; `Infinity` shares for as long as the computation runs.
- `CacheModule.forRootAsync({ imports, inject, useFactory })`, or `{ storages: { name: { inject, useFactory } } }` for several: storages built with Nest's dependency injection, referred to by name with `Cache({ storage: "name" })`. Each is a provider under `cacheStorageToken(name)`, so tests can override it; a factory that returns `null` turns caching off. Until a name is provided, its methods run without caching and a warning is logged; a name used in the application but not provided fails startup.
- TypeScript 5.0 or later is stated as the minimum. The checks hold under `strict` and under Nest's default tsconfig.

### Changed

- A computation that runs longer than 30 seconds is no longer shared with callers that arrive after that: they run the method again, once per deadline, and a warning is logged. Raise `deadline` on a method that is slow on purpose.
- A `required` persistent fill that takes longer than 30 seconds fails startup. Raise `deadline` on its decorator if the warmup takes longer.

## 2.0.0 - 2026-12-09

Upgrade guide: [MIGRATION.md](./MIGRATION.md).

### Breaking

- `ICacheStorage` is `get` / `set` / `delete`. `has` is no longer part of it, and `get` reports a missing value with `null` or `undefined`.
- A bust runs after the decorated method has finished, not before it.
- Values are stored under new names (`omacache:e:…`, `omacache:g:…`). Values written by 1.x are not read.
- Persistent caches are filled on `onApplicationBootstrap` and always computed anew at startup.
- A temporal `ttl` that is not a positive finite number, a refresh interval that is not positive or exceeds 2,147,483,647 ms, a second declaration of a persistent key on one storage, and an unknown `kind` throw when the class is defined.
- An argument selected by `paramIndex` that cannot be identified (a function, a symbol or a circular structure anywhere inside it, or a built-in such as `Error`, `Promise` or `Headers`) throws a `TypeError` when the method is called.
- Node.js 20 or later.

### Added

- `cache.temporal()`, `cache.persistent()` and `cache.bust()`: one decorator per kind, with defaults (`ttl`, `required`) that a decorator can override.
- `required` persistent caches: startup waits for them and fails when they cannot be filled.
- Concurrent calls for the same entry share one execution.
- Storage failures are caught and logged through Nest's `Logger` (context `Omacache`); the decorated method serves the call.
- `refreshInterval` in milliseconds.
- `DefaultStorage` is exported.
- Type checking: the new decorators accept only methods that return a `Promise`; `persistent` only methods without parameters; `ttl` is required where no default provides it.
- NestJS 12 support.
- Tests against a real Redis with `ioredis` and `redis`.

### Fixed

- A rejected `storage.set` and an error during a scheduled refresh no longer end the process.
- Refresh timers are cleared when the application closes and do not keep the process alive.
- The per-key list of entries, which only grew and lost updates under concurrency, is gone: busting every entry of a key is one storage call, whatever the number of entries.
- A persistent cache no longer keeps the old value after a bust.
- Arguments are told apart by value: different `Map`s, `NaN` and `null`, and `BigInt` no longer collide or throw.
- A hit costs 2 storage calls instead of up to 4.
- A persistent key can be busted from a class other than the one that declares it.

### Deprecated

- `cache({ kind, ... })`, the 1.x form. It keeps working and is removed in 3.0.
- `refreshIntervalSec`, which exists only in that form.
