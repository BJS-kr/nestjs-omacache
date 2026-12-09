# Omacache 2.0 design

Status: awaiting approval. Vocabulary follows [GLOSSARY.md](../../../GLOSSARY.md). Two decisions are also recorded as ADRs in [docs/adr](../../adr).

## Intent

The repository has had no commits since 2025-05 and reads as abandoned. A review of 1.x found defects that make it unsafe behind a real cache store, all reproduced against the current source:

| # | Defect in 1.x | Observed |
|---|---|---|
| 1 | A rejected `storage.set` is never caught | process exits |
| 2 | An error during a scheduled refresh is never caught | process exits |
| 3 | Refresh timers are never cleared | process cannot exit |
| 4 | The per-key list of entries only grows | 50,000 list items for an LRU of 100 |
| 5 | That list is read, modified and rewritten without atomicity | 50 entries cached, 1 listed, 49 survive a bust |
| 6 | Bust runs before the write | persistent cache keeps the old value forever |
| 7 | Arguments are keyed with `JSON.stringify` | different `Map`s share an entry; `NaN` and `null` share an entry; `BigInt` throws |
| 8 | No protection against concurrent misses | 100 concurrent calls run the method 100 times |
| 9 | A hit on a key with arguments costs four storage calls | 2 `has` + 2 `get` |

2.0 brings the package to a state that can be trusted in production in one step, without growing it beyond a small, simple package.

## Goals

- Fix every defect in the table, each covered by a regression test.
- Upgrading from 1.x requires changing only the storage implementation. Existing decorator code compiles and behaves as documented below.
- A cache failure never becomes a service failure.
- Verified against real Redis before release.

## Non-goals

- Hit/miss event hooks, stale-while-revalidate, coordination of refreshes across instances. All can be added later without breaking changes.
- A Redis dependency or a shipped Redis storage. Tested examples are provided instead.
- A timeout imposed by the library on storage calls.
- An ESM build. The package stays CommonJS.
- A function option for building keys (`keyBy`).
- A module configuration API (`forRoot`).
- Maintenance of 1.x after 2.0 is released.

## Anti-goals

- Returning a result that was computed for different arguments.
- Ending the host process, or failing a request, because the storage failed.
- Reporting a successful write as failed because busting failed afterwards.
- Serving a pre-write value indefinitely after a bust completed.

## Constraints

- Nest 10, 11 and 12. Node 20 or later. CommonJS output only. Nest 12 is published as ES modules only, so using it from this package needs Node 20.19 or later; that is a requirement of the combination, stated in the README, and `engines.node` stays `>=20`.
- `lru-cache` 11 for the default storage. No other runtime dependency.
- Legacy (experimental) TypeScript decorators, as Nest uses.

## Approaches

Three forks shaped the design. Each was decided in conversation.

**What may break.** (a) Keep decorator usage, change the storage contract. (b) Keep both behind a compatibility layer. (c) Redesign both. Chosen: (a), later extended by the builder methods below, with the 1.x decorator form kept working. (b) cannot fix defects 4, 5 and 9, which come from the contract itself. (c) forces every application to rewrite every decorator.

**How to bust all entries of a key.** (a) A generation token per key. (b) Keep the list and require atomic set operations from the storage. (c) Require delete-by-prefix from the storage. Chosen: (a). See [ADR 0001](../../adr/0001-generation-tokens-for-busting-a-whole-key.md).

**Where the kind is stated.** (a) In each decorator's options, as in 1.x. (b) Builder methods on the factory. Chosen: (b), with (a) kept as a deprecated form. See [ADR 0002](../../adr/0002-kind-as-builder-methods.md).

## Public API

```ts
import { Cache, CacheModule, DefaultStorage, ICacheStorage, MINUTE, HOUR } from "nestjs-omacache";

const cache = Cache({ storage: new DefaultStorage(50_000) }); // storage is optional

export const Temporal = cache.temporal({ ttl: 10 * MINUTE });
export const Persistent = cache.persistent({ required: true });
export const Bust = cache.bust();

class UserService {
  @Temporal({ key: "user", paramIndex: [0] })                  // ttl from the default
  async find(id: string) {}

  @Temporal({ key: "feed", ttl: 30_000 })                      // overrides the default
  async feed() {}

  @Persistent({ key: "config", refreshInterval: 3 * HOUR })    // required from the default
  async config() {}

  @Persistent({ key: "banner", required: false })              // overrides the default
  async banner() {}

  @Bust({ key: "user", paramIndex: [0], addition: [{ key: "feed" }] })
  async update(id: string) {}
}
```

### `Cache(config?)`

- `config.storage` is optional. When `config` or `config.storage` is absent, a new `DefaultStorage()` is used.
- Returns a value that has three builder methods and is also callable (the deprecated form).

### Builder methods

| Method | Defaults it accepts | Options of the decorator it returns |
|---|---|---|
| `temporal(defaults?)` | `ttl?` | `key`, `ttl?`, `paramIndex?` |
| `persistent(defaults?)` | `required?` | `key`, `refreshInterval?`, `required?` |
| `bust()` | none | `key`, `paramIndex?`, `bustAllChildren?`, `addition?` |

- An option on the decorator overrides the default. With neither given, `required` is `false`.
- `ttl` and `refreshInterval` are milliseconds. `ttl` must be a positive finite number. A temporal decorator with no `ttl` from either place throws when the decorator is applied (class definition time). In types, `ttl` is required on the decorator exactly when the defaults do not provide it.
- `addition` items have `key`, `paramIndex?`, `bustAllChildren?`, and read their arguments from the same call as the main bust.
- `refreshIntervalSec` is not accepted by `persistent()` decorators (type error).

### Type constraints on the new decorators

- All three kinds can only be applied to methods that return a `Promise`. Applying one to a synchronous method is a compile error.
- `persistent()` decorators can only be applied to methods without parameters. The 1.x runtime check stays as well: calling a persistent method with arguments throws.
- These constraints are verified by compile-time tests (`@ts-expect-error`).

### Deprecated form

`cache({ key, kind: "temporal" | "persistent" | "bust", ... })` accepts exactly the 1.x options, with 1.x's loose typing (no constraints above), and is marked `@deprecated`. It maps onto the same implementation as the builder methods with no defaults; `refreshIntervalSec` is converted to milliseconds. It is to be removed in 3.0.

### `CacheModule`

Imported once, anywhere, as in 1.x. It scans every controller and provider of the application. It is responsible for filling persistent caches at startup, enforcing `required`, and clearing refresh timers at shutdown. Without it, caches still work and are filled on first call.

### `DefaultStorage`

Exported. `new DefaultStorage(max = 10000)`. Implements the contract, plus `has(key)` and `clear()` as its own methods.

## Storage contract

```ts
export interface ICacheStorage {
  get(key: string): unknown;                           // may return a Promise
  set(key: string, value: unknown, ttl?: number): unknown;   // ttl in ms; absent = no expiry
  delete(key: string): unknown;
}
```

- `get` returning `null` or `undefined` means "not stored".
- `has` is no longer part of the contract and is never called. Implementations that still have it keep compiling.
- The library stores two kinds of values: entry envelopes (plain objects) and generation tokens (strings). A storage must return what was stored, at least to the fidelity of a JSON round trip.
- Every call must settle, by resolving or rejecting, within a time the application can afford to wait. The library puts no deadline of its own on storage calls: bounding them (command timeout, no offline queue) is done in the storage's client, as is conventional. A call that never settles stalls the calls waiting on it.
- Results that do not survive a JSON round trip (`Date`, `Map`, class instances) come back altered from a serializing storage. This is the storage's concern and is documented, as is the fact that the default storage returns the same object to every caller, so mutating a result mutates the cache.

A complete Redis implementation is therefore the following, on a client configured to fail fast instead of queueing commands while disconnected. The README examples for `ioredis` and `redis` show that configuration, and they are the storages the Redis tests run on.

```ts
class RedisStorage implements ICacheStorage {
  async get(key: string) { return JSON.parse(await client.get(key)); }
  async set(key: string, value: unknown, ttl?: number) {
    const json = JSON.stringify(value);
    return ttl ? client.set(key, json, "PX", ttl) : client.set(key, json);
  }
  async delete(key: string) { return client.del(key); }
}
```

## What is stored

| | Storage key | Value | ttl |
|---|---|---|---|
| Generation token of a key | `omacache:g:<key>` | a random token (`crypto.randomUUID()`) | none |
| Entry | `omacache:e:<key>` plus `:<args>` when the entry depends on arguments | `{ v: <result>, g: <token> }` | temporal: `ttl`; persistent: none |

- An entry is a hit only when the stored value is an object whose `g` equals the key's current token. Anything else is a miss. `v` may be `null` or `undefined`; both are cached.
- The token and the entry are read concurrently, so a hit costs one round trip of latency and two storage calls, for every kind.
- When a key has no token, one is created and stored before the result is stored. Two processes creating a token at the same moment converge on the last one written; entries written with the other are misses.
- Busting every entry of a key replaces its token. Entries of older generations are never read again; they are overwritten on the next miss or expire.
- A result computed before a bust is stored with the token that was read before computing. If the key was busted meanwhile, that write is a miss for every reader. This holds across processes.
- The `omacache:` prefix is new, so values written by 1.x are never read by 2.0. No flush is needed to upgrade. 1.x values without a ttl (persistent values and the old lists) stay in a shared storage until removed; the migration guide says how to find them.

This refines [ADR 0001](../../adr/0001-generation-tokens-for-busting-a-whole-key.md): the token validates an entry instead of being part of its storage key. The ADR is to be updated to say so.

## Identifying an entry by arguments

`<args>` is a canonical text of the arguments selected by `paramIndex`, in that order.

- Strings are quoted and escaped as in JSON. `null`, booleans and finite numbers are written bare. `-0` is `0`.
- `undefined`, `NaN`, `Infinity`, `-Infinity` and `bigint` have their own bare forms (for example `undefined`, `NaN`, `12n`), which cannot collide with a quoted string.
- Arrays keep their order.
- A value with a `toJSON` method (for example `Date`, a Mongo `ObjectId`, `Buffer`) is replaced by the result of `toJSON()`.
- Other objects, including class instances, are written from their own enumerable string-keyed properties, sorted by name. Properties whose value is `undefined` are omitted, so `{ page: 1, q: undefined }` and `{ page: 1 }` are the same entry.
- `Map` and `Set` have their own forms, with members sorted by their canonical text. `RegExp` and `URLSearchParams` are written from their string form, and typed arrays from their type name and elements.
- Any other built-in whose state is not in enumerable properties and that has no `toJSON` (for example `Error`, `ArrayBuffer`, `WeakMap`, `Promise`) throws, as do a function, a symbol and a circular reference. The error is a `TypeError` naming the key and the argument position. For a bust, this check happens before the original method runs.
- Known limit, to be documented: an instance of a user class that keeps all its state in `#private` fields looks empty and cannot be told apart from another one. Such a class needs a `toJSON` to be used as an argument. Empty class instances are not rejected, because a query DTO with no field set is a legitimate argument.
- When `<args>` is longer than 200 characters it is replaced by `#` followed by its SHA-256 in hex.

## Behavior

### Temporal read

1. Build `<args>`. Concurrent calls for the same entry in the same process share one execution: later callers receive the first caller's result, or its error.
2. Read token and entry. On a hit, return `v`.
3. On a miss, run the original method. If it throws, the error propagates and nothing is stored.
4. Return the result. Storing it is not awaited; a storing failure is logged.

### Bust

1. Build `<args>` for the main target and every `addition` (throws here if an argument cannot be identified).
2. Run the original method and remember its result or error.
3. Whether it returned or threw, bust every target and wait for all of them:
   - a persistent key: replace the token, then start refilling it without waiting for the refill;
   - `bustAllChildren: true`: replace the token;
   - otherwise: delete the one entry identified by the arguments (or the argument-less entry when `paramIndex` is absent). If a computation of that entry is in flight in this process, its result is not stored.
4. A failed bust is logged, never thrown.
5. Return the result or rethrow the error from step 2.

Busting a persistent key works from any class that uses a decorator built on the same storage, not only from the class that declares it.

Known limit, to be documented: deleting a single entry cannot stop another process from storing a value it started computing before the bust. That value lives at most one `ttl`.

### Persistent

- A persistent key can be declared once per storage. A second declaration throws when the decorator is applied, naming both methods.
- Read: as a temporal read without arguments and without ttl. While a refill is in flight, readers in the same process wait for it and receive the new value.
- Fill: read the token (creating it if absent), run the original method on the bound instance, store the result. A fill always computes; it does not reuse a value already in the storage. (1.x reused it, so a deploy did not refresh a persistent value held in Redis.)
- Startup, driven by `CacheModule` once all modules are initialized (`onApplicationBootstrap`), for each discovered persistent method: bind the instance, start its refresh timer, and fill.
  - `required: false`: the fill is not awaited. A failure is logged and the key is filled on the next call.
  - `required: true`: all required fills run concurrently and are awaited. If the original method throws or any storage call of the fill fails, application startup fails with an error naming the key, with the original error as `cause`.
  - A required persistent method on a provider that is not statically scoped cannot be filled at startup and fails startup with a message saying so.
- Refresh: every `refreshInterval`, fill. A failure is logged and the previous value keeps being served. Timers never keep the process alive (`unref`).
- Shutdown (`onModuleDestroy`): clear timers and unbind instances, so a second application in the same process (tests) starts clean.
- Without `CacheModule`: the instance is bound and the timer started on the first call. If the key is `required`, a warning is logged once.

## Failure policy

Storage failures are caught everywhere except in a required fill at startup. A failure is a storage call that throws or rejects; a call that never settles is outside this policy (see Storage contract).

| Where | Effect | Log (via Nest `Logger`, context `Omacache`) |
|---|---|---|
| reading token or entry | the original method runs; its result is not stored | `Failed to read key "user" from the storage. The original method was called instead.` |
| storing an entry | result returned normally | `Failed to store an entry of key "user". The next call may run the original method again.` |
| bust | write result returned normally | `Failed to bust key "user". Its entries may be served stale until their ttl ends.` For a persistent key: `...may be served stale until it is refreshed or busted again.` |
| refresh | previous value kept | `Failed to refresh key "config". The previous value is still served.` |
| fill at startup, not required | filled on next call | `Failed to fill key "config" at startup. It may be filled on the next call.` |
| refill after a bust | filled on next call | `Failed to refill key "config" after a bust. It may be filled on the next call.` |
| required without module | none | `Key "config" is required, but CacheModule is not imported. It was not filled at startup.` |

- Messages state the fact neutrally and add at most one short "may" clause about the consequence. The causing error is passed along so its stack is logged.
- Logs for the same operation on the same key are limited to one per 10 seconds, with the number suppressed reported on the next one. Bust failures are never suppressed.

## Tests

- The behavior suite runs against three storages: `DefaultStorage`, a storage on `ioredis`, and a storage on `redis` (node-redis). The two Redis storages are the same code the README shows.
- One regression test per defect in the Intent table.
- Redis-only cases: two applications sharing one Redis see each other's busts; several hundred concurrent calls mixed with busts leave no pre-bust value readable; the connection is dropped and restored mid-run while calls keep succeeding and failures are logged; real ttl expiry; values written in the 1.x format are ignored.
- Compile-time tests for the type constraints and for `ttl` being required only without a default.
- Time-dependent in-memory tests use fake timers or an injected clock instead of real sleeps where the storage allows it. The current suite takes 27 seconds; the in-memory suite should take a few seconds.
- Redis runs locally through Docker and in CI through a service container. In CI a missing Redis is a failure, not a skip.
- CI matrix: Node 20, 22, 24 by Nest 10, 11, 12.
- `strict` TypeScript.

## Documentation

- README rewritten around the builder methods, the storage contract, both Redis examples, and a security note: a cache of per-user data must have something that identifies the user among the arguments selected by `paramIndex`.
- `MIGRATION.md`: how to change a 1.x storage, every behavior change (bust timing, concurrent calls sharing one execution, failures swallowed, persistent fill at startup always computing, new storage keys), finding leftover 1.x values, and the deprecated form.
- `CHANGELOG.md` started at 2.0.0.
- Issue #35 closed with the reason `CacheModule` stays application-wide: with `required`, a forgotten import must not silently skip a required cache.

## Release

- 1.1.9 is merged and published first. The `v2` branch is based on it and goes to `main` as one pull request.
- No release candidate. `2.0.0` is tagged once the Redis suite passes in CI.
- `package.json`: version `2.0.0`; peers `@nestjs/common` and `@nestjs/core` `^10 || ^11 || ^12`; `engines.node` `>=20`; `lru-cache` `^11`.

## Left to the builder

- File layout and internal names.
- How in-flight computations, the per-storage registry of persistent keys, and log suppression are implemented.
- The test runner and how TypeScript tests are executed, and the TypeScript version, as long as decorator metadata is emitted and `strict` is on.
- How the Redis connection loss is induced in tests.
- Whether the wrapped method keeps the original's `name`. Metadata set by other decorators must keep working in either decorator order, as in 1.x.
