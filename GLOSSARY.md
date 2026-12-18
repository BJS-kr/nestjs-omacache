# Omacache

A cache decorator factory for NestJS: it remembers the results of controller and service methods in a storage the application provides.

## Language

**Key**:
The name an application gives to one cache. Every result remembered for the same method call shape lives under one key.
_Avoid_: root key, cache name

**Entry**:
One remembered result under a key. A key has a single entry when it ignores arguments, or one entry per distinct argument combination when it depends on them.
_Avoid_: child, cache item

**Identity**:
What tells one entry of a key from another: a tuple of fixed length, such as a user id and a page number. A key without an identity has a single entry.
_Avoid_: args, params, child key

**Declared key**:
A key declared once, with the shape of its identity. Reads and busts that use it are checked against that shape at compile time.
_Avoid_: typed key, key object

**Generation**:
The current lifetime of a key's entries. Entries belong to the generation they were created in, and only entries of the current generation can be read.
_Avoid_: version, namespace, children index

**Bust**:
Discarding remembered results because the data behind them changed. A bust targets one entry, or every entry under a key.
_Avoid_: invalidate, evict, purge

**Temporal cache**:
A cache whose entries are remembered for a limited time and recomputed on the next call after that time ends.
_Avoid_: ttl cache, short-lived cache

**Persistent cache**:
A cache with a single entry that is filled when the application starts and kept until it is busted or refreshed.
_Avoid_: permanent cache, startup cache, set-on-start cache

**Deadline**:
How long callers of an entry share one computation of it. A computation that runs longer is no longer joined, and a persistent fill that runs longer is abandoned; neither is cancelled.
_Avoid_: timeout (nothing is rejected or stopped)

**Provided storage**:
A storage named in `Cache({ storage: name })` and built by `CacheModule.forRootAsync`. Until it is provided, the methods of its caches run without caching.
_Avoid_: lazy storage, async storage

**Required**:
A persistent cache the application must not start without. Startup waits for it to be filled and is aborted if filling fails.
_Avoid_: essential, critical, mandatory
