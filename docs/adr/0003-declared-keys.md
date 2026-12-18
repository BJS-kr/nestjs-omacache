# Declared keys, checked by the compiler, instead of a selector on string keys

In 2.0 an entry is addressed by argument position (`paramIndex`), separately on every read and every bust. Each place that addresses a key has to produce the same text, and nothing checks that it does. A read with `find("42")` and a bust with `rename(42)` miss each other, and a value inside an argument cannot be selected. Both are silent: the data stays stale after a write until its ttl.

In 2.1 `cache.key<Identity>(name)` declares a key once with the shape of its identity, a tuple. The three builders accept the key, optionally with a `by` function that picks the identity from the method's arguments, and the compiler checks every read, bust and direct bust (`key.bust(...)`, `key.bustAll()`) against that shape. The identity is written as the same text `paramIndex` produces, so a declared key and a string key of the same name address the same entries and a codebase can move one decorator at a time. The key belongs to the storage, not to the `Cache()` call, and declaring one name twice on a storage throws.

## Considered Options

- **A selector function `by` on string keys, and a direct bust on them**: fixes values inside an argument and busts from code, but not mismatched types. Two string keys of one name share nothing a compiler can check.
- **A declarative path such as `"0.id"`** instead of `by`: cannot reach values outside the arguments and is checked less strictly than a function.
- **An `addition` list on declared keys** for busting several keys: each `by` has its own parameter and result types, and one list of them cannot be typed without losing the checks. Stacked `@Bust` decorators are used instead.
- **Removing string keys and `paramIndex`**: they stay; whether to deprecate them is for 3.0.
- **Refusing a string-key `@Temporal` without `paramIndex` on a method with parameters**: one entry for every call is a choice the user may make, not a mistake the library should refuse; a type change that breaks 2.0 code does not belong in a minor release. Declared keys are the tool for those who want the check.
