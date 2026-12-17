import { createHash } from "node:crypto";

const MAX_ARGS_TEXT_LENGTH = 200;

/** Built-ins whose state is not in enumerable properties and that have no `toJSON`. */
const UNIDENTIFIABLE: Function[] = [
  Error,
  ArrayBuffer,
  DataView,
  WeakMap,
  WeakSet,
  Promise,
  ...(typeof SharedArrayBuffer === "undefined" ? [] : [SharedArrayBuffer]),
  ...(typeof WeakRef === "undefined" ? [] : [WeakRef]),
];

class Unidentifiable extends Error {}

const tagOf = (object: object): string => Object.prototype.toString.call(object).slice(8, -1);

const BOXED: ReadonlySet<string> = new Set(["Number", "String", "Boolean", "BigInt", "Symbol"]);

const canonical = (value: unknown, ancestors: object[]): string => {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      // String(-0) is "0", and NaN / Infinity get bare forms no string can produce
      return String(value);
    case "boolean":
      return String(value);
    case "undefined":
      return "undefined";
    case "bigint":
      return `${value}n`;
    case "function":
      throw new Unidentifiable("a function");
    case "symbol":
      throw new Unidentifiable("a symbol");
  }

  if (value === null) return "null";

  const object = value as object;

  if (ancestors.includes(object)) {
    throw new Unidentifiable("a circular reference");
  }

  if (typeof (object as { toJSON?: unknown }).toJSON === "function") {
    return canonical((object as { toJSON(): unknown }).toJSON(), ancestors);
  }

  for (const type of UNIDENTIFIABLE) {
    if (object instanceof type) throw new Unidentifiable(`a ${type.name}`);
  }

  const tag = tagOf(object);
  if (BOXED.has(tag)) return canonical((object as { valueOf(): unknown }).valueOf(), ancestors);

  const inside = [...ancestors, object];
  const each = (item: unknown) => canonical(item, inside);

  if (Array.isArray(object)) return `[${object.map(each).join(",")}]`;

  if (object instanceof Map) {
    const members = [...object].map(([k, v]) => `${each(k)}=>${each(v)}`);
    return `Map{${members.sort().join(",")}}`;
  }

  if (object instanceof Set) {
    return `Set{${[...object].map(each).sort().join(",")}}`;
  }

  if (object instanceof RegExp) return `RegExp(${JSON.stringify(String(object))})`;

  if (object instanceof URLSearchParams) {
    return `URLSearchParams(${JSON.stringify(String(object))})`;
  }

  if (ArrayBuffer.isView(object)) {
    const elements = Array.from(object as unknown as ArrayLike<unknown>);
    return `${object.constructor.name}[${elements.map(each).join(",")}]`;
  }

  const record = object as Record<string, unknown>;
  const names = Object.keys(record);

  // A built-in that keeps its state out of its properties (Headers, Blob,
  // Request...) would look like every other one of its kind. An instance of
  // a user's class with no field set is a legitimate argument and stays.
  if (!names.length && tag !== "Object") throw new Unidentifiable(`a ${tag}`);

  const properties = names
    .filter((name) => record[name] !== undefined)
    .sort()
    .map((name) => `${JSON.stringify(name)}:${each(record[name])}`);

  return `{${properties.join(",")}}`;
};

/**
 * The text that tells one entry of a key from another: a canonical form of
 * the values. Empty when the entry does not depend on any. `label` names the
 * position of a value that cannot be identified, for the error.
 */
export const serializeValues = (
  key: string,
  values: readonly unknown[],
  label: (position: number) => string
): string => {
  if (!values.length) return "";

  const parts = values.map((value, position) => {
    try {
      return canonical(value, []);
    } catch (error) {
      if (!(error instanceof Unidentifiable)) throw error;
      throw new TypeError(
        `Cannot identify ${label(position)} of key "${key}": it contains ${error.message}, which cannot tell one entry from another.`
      );
    }
  });

  const text = `[${parts.join(",")}]`;

  return text.length > MAX_ARGS_TEXT_LENGTH
    ? `#${createHash("sha256").update(text).digest("hex")}`
    : text;
};

/** `serializeValues` of the arguments selected by `paramIndex`. */
export const serializeArgs = (
  key: string,
  args: readonly unknown[],
  paramIndex?: readonly number[]
): string => {
  if (!paramIndex?.length) return "";

  return serializeValues(
    key,
    paramIndex.map((index) => args[index]),
    (position) => `argument ${paramIndex[position]}`
  );
};

export const tokenKey = (key: string) => `omacache:g:${key}`;

export const entryKey = (key: string, argsText: string) =>
  argsText ? `omacache:e:${key}:${argsText}` : `omacache:e:${key}`;
