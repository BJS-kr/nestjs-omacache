// Compile-time tests for declared keys, in the style of types.test.ts: the
// compiler is the test. Checked under tsconfig.json and tsconfig.loose.json.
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

  // What an application's own declarations name when it exports its decorators.
  const temporal: TemporalDecorator<{ ttl: number }> = Temporal;
  const persistent: PersistentDecorator = Persistent;
  const bust: BustDecorator = Bust;
  const byParameters: DecoratorByParameters<[id: string]> = Temporal({ key: user });
  const byArguments: DecoratorByArguments<[id: string]> = Bust({
    key: user,
    by: (id: string) => [id],
  });

  return { Allowed, Refused, temporal, persistent, bust, byParameters, byArguments };
};

it("declared key types hold (checked by the compiler when this file is loaded)", () => {});
