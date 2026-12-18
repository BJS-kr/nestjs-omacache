// Compile-time tests for declared keys, in the style of types.test.ts: the
// compiler is the test. Checked under tsconfig.json and tsconfig.loose.json.
//
// Regressions for the problems of the 2.1 design
// (docs/superpowers/specs/2026-12-17-declared-keys-design.md), against
// declared keys, are marked "Regression: problem N" here and in key.test.ts.
import { it } from "node:test";
import { Cache, DefaultStorage, MINUTE } from "..";
import type {
  BustDecorator,
  DecoratorByArguments,
  DecoratorByParameters,
  Identity,
  Key,
  PersistentDecorator,
  TemporalDecorator,
} from "..";

export const neverCalled = () => {
  const cache = Cache({ storage: new DefaultStorage() });

  const a: Key = cache.key("a");
  const b: Key<[id: string]> = cache.key<[id: string]>("b");
  const c = cache.key<[a: string, b: number | undefined]>("c");

  void b.bust("1");
  void b.bustAll();
  void a.bust();
  void c.bust("1", undefined);

  // @ts-expect-error an identity has no optional elements
  cache.key<[id?: string]>("d");

  // @ts-expect-error an identity has a fixed length
  cache.key<string[]>("e");

  // @ts-expect-error an identity has no rest elements
  cache.key<[string, ...number[]]>("f");

  // @ts-expect-error the identity of b is a string
  void b.bust(1);

  // @ts-expect-error the identity of b has one element
  void b.bust();

  // @ts-expect-error a has no identity
  void a.bust("x");

  const identity: Identity = ["1", 2];

  return { a, b, c, identity };
};

export const decoratorsNeverApplied = () => {
  const cache = Cache({ storage: new DefaultStorage() });
  const Temporal = cache.temporal({ ttl: MINUTE });
  const Persistent = cache.persistent();
  const Bust = cache.bust();
  const user = cache.key<[id: string]>("user");
  const stats = cache.key("stats");

  class Allowed {
    @Temporal({ key: user })
    async find(id: string) {
      return id;
    }

    @Temporal({ key: user, deadline: 5_000 })
    async findWithDeadline(id: string) {
      return id;
    }

    @Temporal({ key: user, by: (id: string) => [id], deadline: Infinity })
    async findBy(id: string) {
      return id;
    }

    @Temporal({ key: user, by: (id: string) => [id] })
    async findWith(id: string, fresh: boolean) {
      return [id, fresh];
    }

    @Temporal({ key: stats })
    async stats() {
      return 1;
    }

    @Persistent({ key: stats })
    async load() {
      return 1;
    }

    // Regression: problem 3, a value inside an argument identifies the entry.
    @Bust({ key: user, by: (dto: { id: string }) => [dto.id] })
    async rename(dto: { id: string; name: string }) {
      return dto;
    }

    @Bust({ key: user, by: (id: number) => [String(id)] })
    async renameById(id: number, name: string) {
      return [id, name];
    }

    @Bust({ key: user, all: true })
    async reindex(n: number) {
      return n;
    }

    @Bust({ key: user })
    @Bust({ key: stats, all: true })
    async both(id: string) {
      return id;
    }
  }

  class Refused {
    // Regression: problem 2, a bust whose argument has another type than the read's.
    // @ts-expect-error the parameters are [number], the identity is [string]
    @Bust({ key: user })
    async renameById(id: number) {
      return id;
    }

    // @ts-expect-error a parameter that is not part of the identity needs `by`
    @Temporal({ key: user })
    async findWith(id: string, fresh: boolean) {
      return [id, fresh];
    }

    // Regression: problem 1, one entry shared across calls with different arguments.
    // @ts-expect-error a key with one entry on a method with parameters
    @Temporal({ key: stats })
    async statsFor(id: string) {
      return id;
    }

    // @ts-expect-error no parameter where the identity needs an id
    @Temporal({ key: user })
    async none() {
      return 1;
    }

    // Regression: problem 2, through by.
    // @ts-expect-error by returns [number], the identity is [string]
    @Bust({ key: user, by: (dto: { id: number }) => [dto.id] })
    async a(dto: { id: number }) {
      return dto;
    }

    // @ts-expect-error by takes a dto, the method is called with a string
    @Bust({ key: user, by: (dto: { id: string }) => [dto.id] })
    async b(id: string) {
      return id;
    }

    // @ts-expect-error a persistent key has no identity
    @Persistent({ key: user })
    async c() {
      return 1;
    }

    // @ts-expect-error paramIndex belongs to string keys
    @Temporal({ key: user, paramIndex: [0] })
    async d(id: string) {
      return id;
    }

    // @ts-expect-error bustAllChildren belongs to string keys: a declared key uses all
    @Bust({ key: user, bustAllChildren: true })
    async e() {
      return 1;
    }

    // @ts-expect-error an unannotated parameter of by is unknown, not any
    @Bust({ key: user, by: (dto) => [dto.id] })
    async f(id: string) {
      return id;
    }

    // @ts-expect-error an unannotated parameter of by is unknown, not any
    @Temporal({ key: user, by: (dto) => [dto.id] })
    async g(id: string) {
      return id;
    }

    // @ts-expect-error a temporal cache needs a method that returns a promise
    @Temporal({ key: user })
    syncFind(id: string) {
      return id;
    }
  }

  // What `by` returns must be the identity: same element types and same length.
  const pair = cache.key<[org: string, id: string]>("pair");
  type Dto = { id: string; org: string; page: number };
  const pickId = (dto: Dto): [string] => [dto.id];

  class ByAllowed {
    @Temporal({ key: user, by: (dto: Dto) => [dto.id] })
    async a(dto: Dto) {
      return dto;
    }

    @Bust({ key: user, by: (dto: Dto) => [dto.id] })
    async b(dto: Dto) {
      return dto;
    }

    @Temporal({ key: pair, by: (dto: Dto) => [dto.org, dto.id] })
    async c(dto: Dto) {
      return dto;
    }

    @Bust({ key: pair, by: (dto: Dto) => [dto.org, dto.id] })
    async d(dto: Dto) {
      return dto;
    }

    @Temporal({ key: user, by: pickId })
    async e(dto: Dto) {
      return dto;
    }

    @Bust({ key: user, by: pickId })
    async f(dto: Dto) {
      return dto;
    }

    @Temporal({ key: user, by: (dto: Dto) => [dto.id] as const })
    async g(dto: Dto) {
      return dto;
    }

    @Bust({ key: user, by: (dto: Dto) => [dto.id] as const })
    async h(dto: Dto) {
      return dto;
    }
  }

  class ByRefused {
    // @ts-expect-error by returns an element more than the identity has
    @Temporal({ key: user, by: (dto: Dto) => [dto.id, dto.page] })
    async a(dto: Dto) {
      return dto;
    }

    // @ts-expect-error by returns an element more than the identity has
    @Bust({ key: user, by: (dto: Dto) => [dto.id, dto.page] })
    async b(dto: Dto) {
      return dto;
    }

    // @ts-expect-error by returns an element less than the identity has
    @Temporal({ key: pair, by: (dto: Dto) => [dto.id] })
    async c(dto: Dto) {
      return dto;
    }

    // @ts-expect-error by returns an element less than the identity has
    @Bust({ key: pair, by: (dto: Dto) => [dto.id] })
    async d(dto: Dto) {
      return dto;
    }

    // @ts-expect-error by returns an array, not a tuple of the identity's length
    @Temporal({ key: user, by: (dtos: Dto[]) => dtos.map((dto) => dto.id) })
    async e(dtos: Dto[]) {
      return dtos;
    }

    // @ts-expect-error by returns an array, not a tuple of the identity's length
    @Bust({ key: user, by: (dtos: Dto[]) => dtos.map((dto) => dto.id) })
    async f(dtos: Dto[]) {
      return dtos;
    }
  }

  // What an application's own declarations name when it exports its decorators.
  const temporal: TemporalDecorator<{ ttl: number }> = Temporal;
  const persistent: PersistentDecorator = Persistent;
  const bust: BustDecorator = Bust;
  const byParameters: DecoratorByParameters<[id: string]> = Temporal({ key: user });
  const byArguments: DecoratorByArguments<[id: string]> = Bust({
    key: user,
    by: (id: string) => [id],
  });

  return { Allowed, Refused, ByAllowed, ByRefused, temporal, persistent, bust, byParameters, byArguments };
};

it("declared key types hold (checked by the compiler when this file is loaded)", () => {});
