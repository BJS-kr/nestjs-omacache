# Declared Keys Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add declared keys to nestjs-omacache 2.1, so the compiler checks that every read, bust and direct bust of a key identifies its entries the same way.

**Architecture:** `cache.key<Identity>(name)` returns a `Key` registered on the storage's `CacheEngine`. The three builders gain overloads that take a `Key`, with an optional `by` selector, and turn the identity into the same argument text `paramIndex` produces, so stored names do not change. Direct busts call the existing `CacheEngine.bust`. Read, store, bust and fill behavior is unchanged.

**Tech Stack:** TypeScript (legacy decorators), NestJS 10/11/12, `node:test` through `ts-node`, Redis via `ioredis` and `redis` for the storage matrix.

**Spec:** [docs/superpowers/specs/2026-12-17-declared-keys-design.md](../specs/2026-12-17-declared-keys-design.md)

## Global Constraints

- Additive: 2.0 code keeps compiling and behaving the same, except the string-key temporal tightening (Task 3).
- Stored names and values do not change. A declared key `"user"` with identity `[a, b]` and a string key `"user"` with `paramIndex` selecting `a, b` address the same entries.
- Compile-time checks hold under `strict` and under the Nest CLI default tsconfig (`strict` off, `strictNullChecks: false`, `noImplicitAny: false`).
- Published types use nothing newer than TypeScript 5.0 (no `NoInfer`).
- An identity tuple has a fixed length and no optional or rest elements.
- A declared key belongs to the storage (the `CacheEngine`), not to the `Cache()` call.
- Direct busts never reject because the storage failed; a failure is logged as a decorator bust failure is. An unidentifiable value rejects with a `TypeError`.
- No new runtime dependency. Node 20 or later. CommonJS output.

## Review Focus

1. A direct bust while a read of the same entry is in flight: the in-flight result must not be stored (it predates the write). Test in Task 1.
2. `user.bustAll()` on a key that has never been read, then a read: the read computes and is a hit afterwards. Test in Task 1.
3. Two stacked `@Bust` decorators, one with `by`: each must see the method's real arguments, not the inner wrapper's. Test in Task 2.
4. A key used with decorators of a different `Cache()` call: throws when it is on another storage, works when it is on the same storage object. Test in Task 2.
5. A declared key on a Nest controller route with `@Param`, busted from another controller through `by`: works through the real request pipeline. Test in Task 2.

---

### Task 1: Declaring keys and direct busts

**Files:**
- Create: `lib/key.ts`
- Modify: `lib/serialize.ts`, `lib/engine.ts`, `lib/cache.ts`, `lib/index.ts`, `package.json`, `.github/workflows/ci.yml`
- Create: `tsconfig.loose.json`
- Test: `lib/test/key.test.ts`, `lib/test/serialize.test.ts`, `lib/test/key.types.test.ts`

**Interfaces:**
- Produces:
  - `lib/key.ts`: `export type Identity = readonly unknown[]`; `export interface Key<I extends Identity = []> { readonly name: string; bust(...identity: I): Promise<void>; bustAll(): Promise<void> }`; `createKey<I extends Identity>(name: string, engine: CacheEngine): Key<I>`; `engineOf(key: Key<Identity>): CacheEngine | undefined` (module-level `WeakMap`, so `engine` never appears in the published types).
  - `lib/serialize.ts`: `serializeValues(key: string, values: readonly unknown[], label: (position: number) => string): string`. Same canonical form and 200-character hashing as today; `""` for an empty list. `serializeArgs` keeps its signature and delegates, labelling position `i` as `` `argument ${paramIndex[i]}` ``.
  - `lib/engine.ts`: `CacheEngine.declareKey(name: string): void`, throws `Key "${name}" is already declared on this storage.` on a second call with the same name.
  - `CacheBuilders.key<I extends Identity = []>(name: …): Key<I>`, refusing at compile time an `I` with optional or rest elements (technique is the implementer's; the type tests below are the contract).
  - `lib/index.ts` exports `type Key`, `type Identity`.

- [ ] **Step 1: Write the failing tests**

`lib/test/serialize.test.ts`, add:
- `"serializes values exactly as paramIndex selects them"`: `equal(serializeValues("k", ["a", 1], (i) => \`argument ${i}\`), serializeArgs("k", ["a", 1], [0, 1]))`; `equal(serializeValues("k", [], () => ""), "")`.
- `"names the position given by the label when a value cannot be identified"`: `throws(() => serializeValues("user", [() => 1], (i) => \`element ${i} of what by returned\`), { name: "TypeError", message: /element 0 of what by returned of key "user"/ })` (adjust the message shape to match the existing `Cannot identify … of key "user"` sentence).

`lib/test/key.test.ts`, for every `storageFixtures` entry, inside `withStorage`:
- `"busts one entry directly"`: string-key `@Temporal({ key: "user", paramIndex: [0] })` method counting calls; read `"1"` and `"2"`; `await cache.key<[string]>("user").bust("1")`; read both again; calls `["1", "2", "1"]`.
- `"busts every entry directly"`: same setup, `await user.bustAll()`; calls `["1", "2", "1", "2"]`.
- `"busts and refills a persistent key directly"`: string-key `@Persistent({ key: "config" })` returning `++n`; read gives `1`; `await cache.key("config").bust()`; next read gives `2`.
- `"does not store a read that was in flight when the direct bust ran"` (Review Focus 1): read blocked on a `deferred`; `await user.bust("1")`; resolve with `"old"`; the read returns `"old"`; the next read computes again and returns the new value.
- `"reads normally after bustAll on a key never read"` (Review Focus 2): `await user.bustAll()`; read twice; method ran once.
- `"never rejects when the storage fails, and logs"`: `FlakyStorage` failing `set`; `await user.bustAll()` resolves; log contains `failureMessage("bust", "user")`.
- `"rejects with a TypeError for a value that cannot be identified"`: `await rejects(user.bust(Symbol() as any), TypeError)`.

Memory only:
- `"refuses a second declaration of a name on one storage, also through another Cache()"`: `const storage = new DefaultStorage(); Cache({ storage }).key("a"); throws(() => Cache({ storage }).key("a"), /Key "a" is already declared/)`; `Cache({ storage: new DefaultStorage() }).key("a")` does not throw.

`lib/test/key.types.test.ts` (compile-time, same style as `types.test.ts`):
- allowed: `cache.key("a")`, `cache.key<[id: string]>("b")`, `cache.key<[a: string, b: number | undefined]>("c")`; `b.bust("1")`, `b.bustAll()`, `a.bust()`.
- `@ts-expect-error`: `cache.key<[id?: string]>("d")`, `cache.key<string[]>("e")`, `cache.key<[string, ...number[]]>("f")`, `b.bust(1)`, `b.bust()`, `a.bust("x")`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- key serialize` and `npm run typecheck`
Expected: FAIL (`serializeValues` and `cache.key` do not exist).

- [ ] **Step 3: Add the loose type check**

`tsconfig.loose.json` extends `tsconfig.json` with `"strict": false, "noImplicitAny": false, "strictNullChecks": false, "strictBindCallApply": false, "noEmit": true`, same `include`. `package.json`: `"typecheck": "tsc --noEmit -p tsconfig.json && tsc -p tsconfig.loose.json"`. CI: after `npm run typecheck`, add a step `npx -y -p typescript@5.0 tsc --noEmit -p tsconfig.json` named `Types build with TypeScript 5.0`.

- [ ] **Step 4: Implement `serializeValues`, `declareKey`, `createKey`, `cache.key`**

`key.bust(...identity)` serializes with `serializeValues(name, identity, (i) => \`argument ${i}\`)` and calls `engine.bust({ key: name, all: false, argsText })`; `bustAll()` calls `engine.bust({ key: name, all: true, argsText: "" })`. `engine.bust` already busts and refills a persistent key whatever `all` is, and never rejects.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm run typecheck && npm test`, then `npm run redis:up && npm run test:redis`
Expected: PASS, including every `@ts-expect-error` under both tsconfigs and under TypeScript 5.0 (`npx -y -p typescript@5.0 tsc --noEmit -p tsconfig.json`). If a refusal cannot hold under `tsconfig.loose.json`, stop and report it: the spec requires both.

- [ ] **Step 6: Commit**

```bash
git add lib/key.ts lib/serialize.ts lib/engine.ts lib/cache.ts lib/index.ts lib/test/key.test.ts lib/test/serialize.test.ts lib/test/key.types.test.ts tsconfig.loose.json package.json .github/workflows/ci.yml
git commit -m "feat: declared keys and direct busts"
```

---

### Task 2: Decorators on declared keys

**Files:**
- Modify: `lib/types.ts`, `lib/cache.ts`, `lib/index.ts`
- Test: `lib/test/key.test.ts`, `lib/test/key.types.test.ts`, `lib/test/module.e2e.test.ts`

**Interfaces:**
- Consumes: `Key`, `Identity`, `engineOf`, `serializeValues` (Task 1).
- Produces, in `lib/types.ts`, exported from `lib/index.ts`:
  - `DecoratorByParameters<I extends Identity>`: a method decorator accepted only on an async method whose `Parameters` are assignable to `I` and `I` to them.
  - `DecoratorByArguments<A extends any[]>`: a method decorator accepted only on an async method whose arguments `(...args: A) => unknown` accepts.
  - `TemporalDecorator<D extends TemporalDefaults = {}>`: the value `temporal(defaults)` returns; call signatures, in this order: `{ key: Key<I>; by: (...args: A) => I } & ttl → DecoratorByArguments<A>`; `{ key: Key<I> } & ttl → DecoratorByParameters<I>`; `TemporalOptions<D> → AsyncMethodDecorator` (string key, unchanged until Task 3). `ttl` follows the same "required unless defaulted" rule as `TemporalOptions<D>`.
  - `PersistentDecorator`: `(options: PersistentOptions) → NoArgsAsyncMethodDecorator`, where `PersistentOptions.key` becomes `string | Key<[]>`.
  - `BustDecorator`: `{ key: Key<I>; all: true } → AsyncMethodDecorator`; `{ key: Key<I>; by: (...args: A) => I } → DecoratorByArguments<A>`; `{ key: Key<I> } → DecoratorByParameters<I>`; `BustOptions → AsyncMethodDecorator` (string key, unchanged).
  - `CacheBuilders.temporal/persistent/bust` return these types.
  - The spike that proved these checks is reproduced in the type tests below; the conditional-type technique it used (intersecting the descriptor with an object whose only property is never-typed and named after the mismatch) works under both tsconfigs.

- [ ] **Step 1: Write the failing tests**

`lib/test/key.types.test.ts`, add (all on `const user = cache.key<[id: string]>("user")`, `const stats = cache.key("stats")`):
- allowed: `@Temporal({ key: user }) async find(id: string)`; `@Temporal({ key: user, by: (id: string) => [id] }) async findWith(id: string, fresh: boolean)`; `@Temporal({ key: stats }) async stats()`; `@Persistent({ key: stats }) async load()`; `@Bust({ key: user, by: (dto: { id: string }) => [dto.id] }) async rename(dto: { id: string; name: string })`; `@Bust({ key: user, by: (id: number) => [String(id)] }) async renameById(id: number, name: string)`; `@Bust({ key: user, all: true }) async reindex(n: number)`; a stacked `@Bust({ key: user }) @Bust({ key: stats, all: true }) async both(id: string)`.
- `@ts-expect-error`: `@Bust({ key: user }) async renameById(id: number)`; `@Temporal({ key: user }) async findWith(id: string, fresh: boolean)`; `@Temporal({ key: stats }) async statsFor(id: string)`; `@Temporal({ key: user }) async none()`; `@Bust({ key: user, by: (dto: { id: number }) => [dto.id] }) async a(dto: { id: number })`; `@Bust({ key: user, by: (dto: { id: string }) => [dto.id] }) async b(id: string)`; `@Persistent({ key: user }) async c()`; `@Temporal({ key: user, paramIndex: [0] }) async d(id: string)`; `@Bust({ key: user, bustAllChildren: true }) async e()`; `@Temporal({ key: user }) syncFind(id: string)` (not async).

`lib/test/key.test.ts`, for every storage fixture:
- `"reads and busts through { key }"`: `find(id)` with `{ key: user }`, `update(id, name)` with `{ key: user, by: (id: string) => [id] }`; read 1, 2; update 1; read 1, 2; calls `["1", "2", "1"]`.
- `"busts through by from a value inside an argument"`: `rename(dto)` with `by: (dto) => [dto.id]`.
- `"busts every entry with all: true"`.
- `"meets string keys in both directions"`: declared-key read + string-key `@Bust({ key: "user", paramIndex: [0] })`, and string-key read with `paramIndex: [0]` + `@Bust({ key: user })`; each bust makes the next read compute.
- `"busts each stacked key with the real arguments"` (Review Focus 3): `@Bust({ key: user, by: (dto) => [dto.id] }) @Bust({ key: feed, by: (dto) => [dto.owner] })` on `update(dto)`; both entries are recomputed, siblings are not.
- `"reads a persistent declared key"`: `@Persistent({ key: config })` behaves as the string form (fill, bust, refill).

Memory only:
- `"stops a bust before the write when by throws"`: `by` throws; `rejects(service.update(...))`; the original did not run.
- `"rejects a by that returns something other than an array"`: `by: (() => "1") as any`; the call rejects with `TypeError` naming key `"user"`.
- `"accepts a key from another Cache() on the same storage and refuses one from another storage"` (Review Focus 4): `const storage = new DefaultStorage(); const user = Cache({ storage }).key<[string]>("user")`; applying `Cache({ storage }).temporal({ ttl: MINUTE })({ key: user })` works; applying `Cache().temporal(...)({ key: user })` throws `/declared on another storage/` when the decorator is applied.

`lib/test/module.e2e.test.ts`, add `"reads and busts a declared key through controllers"` (Review Focus 5): `GET /users/:id` with `@Temporal({ key: user })` on `find(@Param("id") id: string)`; `PUT /users/:id` on another controller with `@Bust({ key: user, by: (id: string) => [id] })` on `rename(@Param("id") id: string, @Body() body: { name: string })`; GET, PUT, GET returns the new name.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm run typecheck && npm test -- key module`
Expected: FAIL (declared keys are not accepted by the builders).

- [ ] **Step 3: Implement the overloads in `lib/types.ts` and the runtime in `lib/cache.ts`**

At decorator application: if `key` is a `Key`, check `engineOf(key) === engine` (else throw `Key "${name}" was declared on another storage.`) and use `key.name`. At call time the argument text is: with `by`, `serializeValues(name, result, (i) => \`element ${i} of what by returned\`)` after checking `Array.isArray(result)` (else `TypeError` ``by of key "${name}" must return an array.``); with a declared key and no `by`, `serializeValues(name, args, (i) => \`argument ${i}\`)` on the call's arguments as passed; with a string key, `serializeArgs` as today. For `@Bust`, this happens before the original runs, as today. `all: true` maps to `{ all: true, argsText: "" }`. Keep `wrap` and the deprecated form unchanged.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run typecheck && npm test && npm run test:redis && npx -y -p typescript@5.0 tsc --noEmit -p tsconfig.json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/types.ts lib/cache.ts lib/index.ts lib/test/key.test.ts lib/test/key.types.test.ts lib/test/module.e2e.test.ts
git commit -m "feat: decorators on declared keys"
```

---

### Task 3: Tighten string-key temporal caches

**Files:**
- Modify: `lib/types.ts`
- Test: `lib/test/types.test.ts`

**Interfaces:**
- Consumes: `TemporalDecorator<D>` (Task 2).
- Produces: `TemporalDecorator<D>`'s string-key signature splits in two: `TemporalOptions<D> & { paramIndex: number[] } → AsyncMethodDecorator`, and `TemporalOptions<D> & { paramIndex?: undefined } → NoArgsAsyncMethodDecorator`. No runtime change: `paramIndex: []` already behaves as an absent one. The deprecated `cache({ kind })` form is untouched.

- [ ] **Step 1: Write the failing tests**

In `types.test.ts`: add to `Refused` `// @ts-expect-error a method with parameters needs paramIndex` on `@Temporal({ key: "q", ttl: MINUTE }) async withParameter(id: number)`; add to `Allowed` `@Temporal({ key: "r", ttl: MINUTE, paramIndex: [] }) async sharedOnPurpose(id: number)`. Keep `Deprecated.syncTemporal` and add a deprecated temporal without `paramIndex` on a method with a parameter, which must still compile. Replace the `const temporal: (options: TemporalOptions) => AsyncMethodDecorator = Temporal` line with `const temporal: TemporalDecorator = Temporal`.

- [ ] **Step 2: Run to verify it fails**

Run: `npm run typecheck`
Expected: FAIL with an unused `@ts-expect-error` on `withParameter`.

- [ ] **Step 3: Split the signature in `lib/types.ts`**

- [ ] **Step 4: Run to verify it passes**

Run: `npm run typecheck && npm test`
Expected: PASS. Every existing test that put a string-key `@Temporal` without `paramIndex` on a method with parameters is a site of problem 1; give it the `paramIndex` the test means, and list each such change in the commit message.

- [ ] **Step 5: Commit**

```bash
git add lib/types.ts lib/test
git commit -m "feat!: string-key temporal caches without paramIndex only on methods without parameters"
```

---

### Task 4: Documentation and release metadata

**Files:**
- Modify: `README.MD`, `CHANGELOG.md`, `GLOSSARY.md`, `MIGRATION.md`, `package.json`, `examples/usage.ts`
- Create: `docs/adr/0003-declared-keys.md`

**Interfaces:**
- Consumes: the public API of Tasks 1 to 3.

- [ ] **Step 1: README**

Usage section rebuilt on declared keys (the spec's Public API example). Sections: declaring a key and its identity; `{ key }`, `{ key, by }`, `all: true`; stacking busts; direct busts; "Same entries as string keys". String keys and `paramIndex` move to a section of their own, with the `paramIndex: []` rule. The per-user note shows `cache.key<[userId: string, …]>`. Requirements table gains `TypeScript | 5.0 or later`. State that the checks hold with Nest's default tsconfig.

- [ ] **Step 2: CHANGELOG 2.1.0, GLOSSARY, ADR, MIGRATION, version**

CHANGELOG `## 2.1.0`: Added (declared keys, `by`, direct busts, exported decorator types); Changed (the Task 3 tightening and its `paramIndex: []` fix). GLOSSARY: **Identity** (what tells one entry of a key from another; _Avoid_: args, params, child key) and **Declared key** (a key declared once with the shape of its identity; _Avoid_: typed key, key object). ADR 0003 from the spec's first Approaches item, in the style of 0001/0002. MIGRATION: a short "2.0 to 2.1" section on the tightening. `package.json` `"version": "2.1.0"`. `examples/usage.ts` uses declared keys.

- [ ] **Step 3: Verify**

Run: `npm run typecheck && npm run build && npm test`
Expected: PASS; `grep -q "@deprecated" dist/cache.d.ts` still succeeds; every code block in the README that uses the public API matches the exported names.

- [ ] **Step 4: Commit**

```bash
git add README.MD CHANGELOG.md GLOSSARY.md MIGRATION.md package.json examples/usage.ts docs/adr/0003-declared-keys.md
git commit -m "docs: declared keys in README, changelog, glossary and ADR"
```
