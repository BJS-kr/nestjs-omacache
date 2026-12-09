# Changelog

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
