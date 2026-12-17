// Compile-time tests for declared keys, in the style of types.test.ts: the
// compiler is the test. Checked under tsconfig.json and tsconfig.loose.json.
import { it } from "node:test";
import { Cache, DefaultStorage } from "..";
import type { Identity, Key } from "..";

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

it("declared key types hold (checked by the compiler when this file is loaded)", () => {});
