import { describe, it } from "node:test";
import { equal, notEqual, ok, throws, match } from "node:assert/strict";
import { entryKey, serializeArgs, serializeValues, tokenKey } from "../serialize";

const one = (value: unknown) => serializeArgs("k", [value], [0]);

describe("serializeArgs", () => {
  it("writes primitives in forms that cannot collide with each other", () => {
    equal(one("a"), '["a"]');
    equal(one(1), "[1]");
    equal(one(-0), "[0]");
    equal(one(true), "[true]");
    equal(one(null), "[null]");
    equal(one(undefined), "[undefined]");
    equal(one(NaN), "[NaN]");
    equal(one(Infinity), "[Infinity]");
    equal(one(-Infinity), "[-Infinity]");
    equal(one(12n), "[12n]");

    notEqual(one("undefined"), one(undefined));
    notEqual(one("NaN"), one(NaN));
    notEqual(one("12n"), one(12n));
    notEqual(one(null), one(NaN));
    notEqual(one("1"), one(1));
  });

  it("uses only the arguments named by paramIndex, in that order", () => {
    equal(serializeArgs("k", ["a", "b", "c"], [0, 2]), '["a","c"]');
    equal(serializeArgs("k", ["a", "b", "c"], [2, 0]), '["c","a"]');
  });

  it("identifies a position the caller did not pass as undefined", () => {
    equal(serializeArgs("k", ["a"], [3]), "[undefined]");
  });

  it("returns an empty text when the entry does not depend on arguments", () => {
    equal(serializeArgs("k", ["a"], undefined), "");
    equal(serializeArgs("k", ["a"], []), "");
  });

  it("ignores the order of object properties and properties that are undefined", () => {
    equal(one({ page: 1, size: 10 }), one({ size: 10, page: 1 }));
    equal(one({ page: 1, q: undefined }), one({ page: 1 }));
    notEqual(one({ page: 1 }), one({ page: 2 }));
    notEqual(one({ a: { b: 1 } }), one({ a: { b: 2 } }));
  });

  it("treats a class instance like a plain object with the same fields", () => {
    class Query {
      page = 1;
      size = 10;
    }
    equal(one(new Query()), one({ size: 10, page: 1 }));
  });

  it("keeps the order of arrays", () => {
    notEqual(one([1, 2]), one([2, 1]));
    equal(one([1, [2, 3]]), one([1, [2, 3]]));
    notEqual(one([]), one({}));
  });

  it("uses toJSON when a value has one", () => {
    equal(one(new Date(1000)), one(new Date(1000)));
    notEqual(one(new Date(1000)), one(new Date(2000)));
    equal(one({ toJSON: () => "x" }), one("x"));
  });

  it("tells Maps and Sets apart by their content, not by insertion order", () => {
    notEqual(one(new Map([["a", 1]])), one(new Map([["b", 1]])));
    notEqual(one(new Map([["a", 1]])), one(new Map([["a", 2]])));
    equal(
      one(new Map([["a", 1], ["b", 2]])),
      one(new Map([["b", 2], ["a", 1]]))
    );
    equal(one(new Set([1, 2])), one(new Set([2, 1])));
    notEqual(one(new Set([1])), one(new Set([2])));
    notEqual(one(new Map()), one({}));
    notEqual(one(new Set()), one([]));
    notEqual(one(new Map()), one(new Set()));
  });

  it("tells RegExps, URLSearchParams and typed arrays apart by their content", () => {
    notEqual(one(/a/g), one(/b/g));
    notEqual(one(/a/g), one(/a/i));
    notEqual(one(/a/g), one("/a/g"));
    notEqual(one(new URLSearchParams("a=1")), one(new URLSearchParams("a=2")));
    notEqual(one(new Uint8Array([1, 2])), one(new Uint8Array([1, 3])));
    notEqual(one(new Uint8Array([1, 2])), one(new Uint16Array([1, 2])));
    notEqual(one(new Uint8Array([1, 2])), one([1, 2]));
  });

  it("refuses values it cannot tell apart, naming the key and the argument position", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const unidentifiable: unknown[] = [
      () => 1,
      Symbol("s"),
      circular,
      new Error("e"),
      new ArrayBuffer(1),
      new WeakMap(),
      Promise.resolve(),
    ];
    for (const value of unidentifiable) {
      throws(
        () => serializeArgs("user", ["ok", value], [0, 1]),
        (error: unknown) => {
          equal(error instanceof TypeError, true);
          match((error as Error).message, /"user"/);
          match((error as Error).message, /argument 1/);
          return true;
        }
      );
    }
  });

  it("accepts the same object twice in one argument", () => {
    const shared = { a: 1 };
    equal(one({ x: shared, y: shared }), one({ x: { a: 1 }, y: { a: 1 } }));
  });

  it("replaces a text longer than 200 characters with its hash", () => {
    const long = one("x".repeat(300));
    match(long, /^#[0-9a-f]{64}$/);
    notEqual(long, one("y".repeat(300)));
    equal(long, one("x".repeat(300)));
    equal(one("x".repeat(100)).startsWith("#"), false);
  });
});

describe("serializeValues", () => {
  it("serializes values exactly as paramIndex selects them", () => {
    equal(serializeValues("k", ["a", 1], (i) => `argument ${i}`), serializeArgs("k", ["a", 1], [0, 1]));
    equal(serializeValues("k", [], () => ""), "");
  });

  it("names the position given by the label when a value cannot be identified", () => {
    throws(() => serializeValues("user", [() => 1], (i) => `element ${i} of what by returned`), {
      name: "TypeError",
      message: /^Cannot identify element 0 of what by returned of key "user": it contains a function, which cannot tell one entry from another\.$/,
    });
  });
});

describe("storage keys", () => {
  it("builds the token key from the key", () => {
    equal(tokenKey("유저:목록"), "omacache:g:유저:목록");
  });

  it("builds the entry key from the key and the argument text", () => {
    equal(entryKey("user", ""), "omacache:e:user");
    equal(entryKey("user", '["1"]'), 'omacache:e:user:["1"]');
  });
});

describe("arguments whose state is not in their properties", () => {
  const text = (value: unknown) => serializeArgs("k", [value], [0]);

  it("reads a boxed primitive as the primitive", () => {
    equal(text(new Number(1)), text(1));
    equal(text(new String("a")), text("a"));
    equal(text(new Boolean(false)), text(false));
    equal(text(Object(10n)), text(10n));
    ok(text(new Number(1)) !== text(new Number(2)));
  });

  it("refuses built-ins that would all look empty, naming the key and the position", () => {
    const lookEmpty: [string, unknown][] = [
      ["Headers", new Headers({ authorization: "Bearer a" })],
      ["Blob", new Blob(["a"])],
      ["FormData", new FormData()],
      ["Request", new Request("http://localhost/a")],
      ["Response", new Response("a")],
      ["AbortController", new AbortController()],
    ];
    for (const [name, value] of lookEmpty) {
      throws(
        () => serializeArgs("user", ["first", value], [1]),
        (error: Error) =>
          error instanceof TypeError &&
          error.message.includes('argument 1 of key "user"') &&
          error.message.includes(name),
        name
      );
    }
  });

  it("still accepts an instance of a user class with no field set", () => {
    class Query {
      page?: number;
    }
    equal(text(new Query()), text({}));
  });

  it("reads an object with a tag of its own from its properties", () => {
    class Tagged {
      constructor(readonly id: number) {}
      get [Symbol.toStringTag]() {
        return "Tagged";
      }
    }
    equal(text(new Tagged(1)), text({ id: 1 }));
    ok(text(new Tagged(1)) !== text(new Tagged(2)));
  });
});
