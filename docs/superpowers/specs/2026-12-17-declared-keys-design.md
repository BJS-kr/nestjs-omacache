# Declared keys design (2.1)

Status: awaiting approval. Vocabulary follows [GLOSSARY.md](../../../GLOSSARY.md). Builds on the [2.0 design](./2026-12-09-omacache-v2-design.md).

## Intent

In 2.0 an entry is addressed by argument position (`paramIndex`), separately on every read and every bust. Each place that addresses the same key has to produce the same text, and nothing checks that it does. A review before this design reproduced four ways that goes wrong, all silent:

| # | Problem | Observed |
|---|---|---|
| 1 | A temporal method with parameters and no `paramIndex` shares one entry across all calls | `profile("alice")`, then `profile("bob")` returns alice's data |
| 2 | A bust whose argument has another type than the read's | read with `find("42")`, bust with `rename(42)`: the database changes, the cache keeps the old value until its ttl |
| 3 | A value inside an argument cannot be selected | `update(dto)` with the id in `dto.id` can only bust by the whole dto, which never matches |
| 4 | A value outside the arguments cannot be used, and there is no bust outside a decorator | the only remedy is `bustAllChildren`, discarding the whole key |

The worst outcomes are serving one user's data to another and serving stale data after a write, with no error, no log and no failing test. 2.1 makes the compiler check that every read and bust of a key identifies its entries the same way.

## Goals

- A key can be declared once with the shape of what identifies its entries. Reads, busts and direct bust calls on a declared key are checked against that shape at compile time.
- Problems 1 to 4 are compile errors or have a supported way out when a declared key is used.
- A value inside an argument or outside the arguments can identify an entry.
- An entry or a whole key can be busted from code, outside a decorator.
- Additive: 2.0 code keeps compiling and behaving the same, with the one exception under "Tightening".

## Non-goals

- Reading or writing an entry from code (`key.get`, `key.set`).
- A ttl or other defaults carried by the key. `ttl` stays on the decorator and on `temporal()`.
- Removing string keys or `paramIndex`. They stay; deprecating them is decided for 3.0, not here.
- Checks across separate applications sharing one storage.

## Anti-goals

- A declared key and a string key of the same name addressing different entries. Moving a codebase over one decorator at a time must keep reads and busts meeting.
- A declared-key decorator that compiles while it identifies entries differently from the key's shape.
- A direct bust that fails a request because the storage failed.

## Constraints

- The compile-time checks hold under `strict` and under the Nest CLI's default tsconfig (`strictNullChecks: false`, no `strictFunctionTypes`). The throwaway sketch was checked under both: every refused form was an error in each. Under `strictNullChecks: false`, `T | undefined` in an identity is `T`, as everywhere else in such a project. The type tests run under both settings.
- The published types use nothing newer than TypeScript 5.0 (no `NoInfer`, for example), so a consumer's compiler that builds 2.0 builds 2.1. The README states TypeScript 5.0 as the minimum.

## Approaches

**Where the shape of an entry's identity lives.** (a) Nowhere, as in 2.0: add a selector function `by` and a direct bust to string keys. (b) In a declared key object, which every decorator and direct bust takes. Chosen: (b). (a) fixes problems 3 and 4 but not 2, because two string keys of the same name share nothing a compiler can check. A throwaway type sketch confirmed (b) works with legacy decorators: six allowed uses compiled and nine refused ones (parameter type mismatch, missing or extra parameters, `by` taking or returning the wrong types, a direct bust with a wrong argument) were all compile errors.

**Selecting a value inside an argument.** (a) A function. (b) A declarative path such as `"0.id"`. Chosen: (a). A path cannot reach values outside the arguments and is checked less strictly. 2.0 left a key-building function out only to keep its scope small.

**Several keys busted by one method.** (a) Stack one `@Bust` per key. (b) An `addition` list as on string keys. Chosen: (a). Each `by` has its own parameter and result types; one list of them cannot be typed without losing the checks. Stacked decorators already work in 2.0.

## Public API

```ts
import { Cache, MINUTE } from "nestjs-omacache";

const cache = Cache({ storage });
export const Temporal = cache.temporal({ ttl: 10 * MINUTE });
export const Persistent = cache.persistent();
export const Bust = cache.bust();

export const user = cache.key<[id: string]>("user");
export const feed = cache.key<[userId: string, page: number]>("feed");
export const config = cache.key("config"); // no identity: one entry

class UserService {
  @Temporal({ key: user })                                   // parameters are [string]: they are the identity
  async find(id: string) {}

  @Temporal({ key: user, by: (id: string) => [id] })         // a parameter that does not identify: `by` is required
  async findWithOptions(id: string, fresh: boolean) {}

  @Persistent({ key: config })
  async config() {}

  @Bust({ key: user, by: (dto: RenameDto) => [dto.id] })
  @Bust({ key: feed, all: true })
  async rename(dto: RenameDto) {}

  @Bust({ key: user })                                       // compile error: [id: number] is not [id: string]
  async renameById(id: number) {}
}

await user.bust("42");      // one entry
await user.bustAll();       // every entry of the key
await config.bust();        // a persistent key: busted and refilled, as by a decorator
```

### `cache.key<Identity>(name)`

- `Identity` is a tuple type, `[]` when omitted. It must have a fixed length and no optional or rest elements; a value that may be absent is written `T | undefined` and passed explicitly. This keeps `["1"]` and `["1", undefined]` from being two entries of the same call.
- The key belongs to the storage it was declared on, not to the `Cache()` call: two `Cache({ storage })` calls on one storage object share one engine in 2.0, and declared names are registered there, next to persistent keys. A key may be used with decorators of any `Cache()` on the same storage.
- Declaring the same name twice on one storage throws, naming the name, even through two `Cache()` calls. Otherwise two declarations with different shapes would address the same entries unchecked. A test that declares keys at module scope gives each run its own storage, as the 2.0 suite already does. A string-key decorator using that name is allowed (see "Same entries as string keys").

### Decorators on a declared key

The three builders accept `key: Key<Identity>` in place of `key: string`. With a declared key, `paramIndex`, `bustAllChildren` and `addition` are not accepted (type error).

| Form | Allowed on | Identity of the call |
|---|---|---|
| `{ key }` | a method whose parameters are exactly `Identity`: each assignable both ways | the call's arguments |
| `{ key, by }` | a method whose arguments `by` accepts, where `by` returns `Identity` | `by(...args)` |
| `@Bust({ key, all: true })` | any async method | none: every entry of the key is busted |

- `@Persistent` accepts only a key whose identity is `[]`, on a method without parameters, as in 2.0.
- `by` is called with the method's arguments, without `this`. It may read anything else in scope (a request context, for example). It runs before the original method, so for a bust a `by` that throws stops the call before the write, as an unidentifiable argument does in 2.0. At runtime its result must be an array; anything else throws a `TypeError` naming the key.
- Passing a key declared on another storage throws when the decorator is applied.

### Direct busts

- `key.bust(...identity)` busts one entry, `key.bustAll()` every entry. On a persistent key both bust the value and start its refill, as a decorator bust does.
- Both resolve once the bust has been attempted. A storage failure is logged as a decorator bust failure is, and never rejects.
- Arguments that cannot be identified throw a `TypeError`, as in 2.0.

### Same entries as string keys

A declared key named `"user"` with identity `[a, b]` addresses exactly the entries a string key `"user"` with `paramIndex` selecting `a, b` addresses: the identity is serialized by the same canonical form, so `@Temporal({ key: user })` and `@Bust({ key: "user", paramIndex: [0] })` meet. The stored names and values do not change. A codebase can move one decorator at a time.

### Tightening string-key temporal caches

> **Reversed on 2026-12-18.** One entry for every call is the user's choice, not a mistake to refuse, and 2.1 stays purely additive. See ADR 0003.

`@Temporal({ key: "name" })` without `paramIndex` is accepted only on a method without parameters (type error otherwise), closing problem 1 for string keys. Sharing one entry across all arguments on purpose is written `paramIndex: []`, which behaves as an absent `paramIndex` did. The deprecated `cache({ kind })` form keeps its loose typing.

This can make 2.0 code fail to compile on a minor release, and ships in 2.1 anyway (decided: a failed build is better than silently mixing users' data). Each such site is either the bug of problem 1 or fixed by adding `paramIndex: []`. The CHANGELOG lists it under Changed with that fix, and the README's upgrade note says so. It is built as the last, separate step of the work.

## Behavior

Nothing in reading, storing, busting, persistent fills or the failure policy changes. A declared key only changes how the argument text of an entry is produced: from `Identity` values instead of from arguments picked by position, through the same canonical serialization and the same 200-character hashing.

## Tests

- Compile-time tests, in the style of `types.test.ts`, for every allowed and refused form in the tables above, including direct busts and `@Persistent` on a key with an identity.
- Behavior tests on all three storages: reads and busts through `{ key }`, `{ key, by }` and `all: true`; direct busts on temporal and persistent keys; stacked busts on two keys; a declared key and a string key of the same name busting each other's entries in both directions.
- Runtime errors: a duplicate declaration (also through two `Cache()` calls on one storage), a key from another storage, `by` returning a non-array, `by` throwing on a bust before the original runs.
- Regression tests for problems 1 to 4, written against declared keys.

## Documentation

- README: declared keys become the main form of the Usage section; string keys and `paramIndex` move to a section of their own. The per-user note shows a key whose identity includes the user.
- CHANGELOG 2.1.0: Added (declared keys, `by`, direct busts) and Changed (the string-key temporal tightening, with the `paramIndex: []` fix).
- GLOSSARY: **Identity**, what tells one entry of a key from another; **Declared key**.
- An ADR for choosing declared keys over a selector on string keys.

## Left to the builder

- Names and placement of internal types and of the `Key` class, as long as `Key` is exported as a type.
- Error message wording, in the style of the 2.0 messages.
- Whether direct busts run through the engine's existing `bust`.
