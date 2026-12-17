# Migrating from 1.x to 2.0

Looking for 2.0 to 2.1? It is [at the end](#from-20-to-21).

Most applications need two changes: the storage (step 1) and a look at the requirements (step 2). Decorators written for 1.x keep compiling and working; moving them to the new form (step 4) can wait until 3.0.

## 1. Change your storage

The contract is now three methods. `has` is gone, `get` says "not stored" by returning `null` or `undefined`, and `ttl` stays in milliseconds.

```typescript
// 1.x
class RedisStorage implements ICacheStorage {
  get(key: string) { ... }
  set(key: string, val: any, ttl: number) { ... }
  has(key: string) { ... }
  delete(key: string) { ... }
}

// 2.0
class RedisStorage implements ICacheStorage {
  async get(key: string) {
    const json = await client.get(key);
    return json === null ? undefined : JSON.parse(json); // undefined or null = not stored
  }
  async set(key: string, value: unknown, ttl?: number) { ... } // without ttl: no expiry
  async delete(key: string) { ... }
}
```

- A storage that still has `has` compiles. It is never called.
- Check that `get` returns `null` or `undefined` for a key that is not there, and nothing else (not `false`, not `""`).
- Check that `set` works without a `ttl`. Tokens and persistent values are stored without one.
- **Make the client fail fast.** 2.0 turns a storage call that throws or rejects into a cache miss, but it cannot do anything about a call that never settles. Set a command timeout and turn off the offline queue. The [README](./README.MD#storage) has complete storages for `ioredis` and `redis` with those options.

## 2. Requirements

- NestJS 10, 11 or 12 (unchanged), Node.js 20 or later. NestJS 12 needs Node.js 20.19 or later.
- A temporal `ttl` must be a positive, finite number of milliseconds. Anything else throws when the class is defined.
- A refresh interval must be positive and at most 2,147,483,647 ms (about 24.8 days, the longest a Node.js timer can be). A negative `refreshIntervalSec`, or one beyond that, throws when the class is defined.
- **Look at the arguments your `paramIndex` selects.** An argument that cannot be identified now throws a `TypeError` when the method is called, naming the key and the position: a function, a symbol or a circular structure anywhere inside the argument (a callback property on an options object, an arrow-function member of a class instance), and built-ins such as `Error`, `Promise` or `Headers`. 1.x dropped these silently, which let different arguments share an entry.
- The same persistent `key` declared twice on one storage throws when the class is defined. In 1.x the second one silently shared the first one's value.

## 3. What behaves differently

Nothing here needs a code change, but each of these is visible.

| | 1.x | 2.0 |
|---|---|---|
| When a bust happens | before the decorated method ran | after it has finished, whether it returned or threw; complete when the call returns |
| Concurrent calls that miss | each ran the method | calls for the same entry in one process share one execution and its result or error |
| A storage call that fails | unhandled rejection; the process could exit | caught: the method serves the call and the failure is logged |
| A refresh that fails | unhandled; the process could exit | logged; the previous value keeps being served |
| Refresh timers | never cleared, kept the process alive | cleared when the application closes; never keep the process alive |
| Persistent value at startup | kept whatever the storage held | always computed anew, so a deploy refreshes it |
| When the startup fill happens | `onModuleInit` | `onApplicationBootstrap` (all modules are initialized) |
| Busting a persistent key | refilled only from the class that declared it | refilled from any class on the same storage; readers wait for the new value |
| How arguments name an entry | `JSON.stringify` | by value: `Map`, `Set`, `Date`, `BigInt`, `NaN`, `undefined` are told apart; object property order does not matter |
| Storage calls per hit | up to 4 | 2, made at the same time |
| Names in the storage | `<key>`, `<key>:<args>`, `<key>__ROOT_KEY__` | `omacache:e:<key>[:<args>]`, `omacache:g:<key>` |
| An unknown `kind` | the method was left uncached, silently | throws when the class is defined |

Because the names in the storage are new, 2.0 never reads what 1.x wrote. **You do not need to flush anything to upgrade.**

1.x and 2.0 instances can run side by side during a rollout, but they share neither entries nor busts. A write handled by a 2.0 instance does not bust what the 1.x instances hold: they keep serving a temporal entry until its ttl ends, and a persistent value until a 1.x instance busts it or is replaced. Keep the rollout short.

### New: `required`

A persistent cache can now hold up startup until it is filled, and fail startup if it cannot be. See the [README](./README.MD#persistent-cache). It is off unless you ask for it.

## 4. Move to the builders (optional until 3.0)

```typescript
// 1.x, deprecated
const cache = Cache({ storage });

@cache({ kind: "temporal", key: "user", ttl: 10 * MINUTE, paramIndex: [0] })
@cache({ kind: "persistent", key: "config", refreshIntervalSec: 60 * 60 })
@cache({ kind: "bust", key: "user", paramIndex: [0] })

// 2.0
const cache = Cache({ storage });
const Temporal = cache.temporal({ ttl: 10 * MINUTE }); // the default ttl is optional
const Persistent = cache.persistent();
const Bust = cache.bust();

@Temporal({ key: "user", paramIndex: [0] })
@Persistent({ key: "config", refreshInterval: HOUR })
@Bust({ key: "user", paramIndex: [0] })
```

- `refreshIntervalSec` (seconds) becomes `refreshInterval` (milliseconds).
- The new decorators only accept methods that return a `Promise`, and `persistent` only methods without parameters. A cached method has always returned a promise; the new types say so. Add `async` to a synchronous method, and `await` where it is called.
- `Cache()` and `Cache({ storage })` are called the same way as before. The value they return can be called as in 1.x and has the three builders on it.

## 5. Remove what 1.x left in a shared storage

Temporal entries of 1.x expire by themselves. Two kinds of 1.x values have no ttl and stay until you delete them:

- the list of entries kept per key: `<key>__ROOT_KEY__`
- persistent values: stored under the bare `<key>`

With Redis, for each key name you used:

```bash
redis-cli --scan --pattern '*__ROOT_KEY__'   # the lists; review, then delete
redis-cli DEL config                          # each persistent key, by its name
```

Nothing written by 2.0 matches these: all of it starts with `omacache:`.

# From 2.0 to 2.1

2.1 adds declared keys (see the [README](./README.MD#declare-a-key-and-its-identity)). Nothing you wrote for 2.0 changes its behavior, and stored names do not change. One thing can stop compiling.

## A string-key `@Temporal` without `paramIndex`

`@Temporal({ key: "profile" })` is now accepted only on a method without parameters. On a method with parameters it shared one entry across all calls: `profile("alice")`, then `profile("bob")` returned alice's data.

For each site the compiler reports:

- If the result depends on a parameter, that is the bug. Select it with `paramIndex`, or declare the key with the identity (`cache.key<[id: string]>("profile")`).
- If one entry for every call is what you want, write `paramIndex: []`. It behaves as an absent `paramIndex` did.

The check applies to options written inline in the decorator. Options held in a variable typed `TemporalOptions`, or passed through a helper, keep the 2.0 typing and are not checked. The deprecated `cache({ kind })` form keeps its loose typing too.
