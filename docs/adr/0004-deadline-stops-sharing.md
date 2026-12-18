# A deadline stops sharing a computation; it does not reject

A cached method shares one computation among concurrent callers of an entry, and a persistent key skips a refresh while a fill runs. A method that never settles therefore held its whole key: every later caller joined it, every later refresh was skipped, and nothing was logged. Without the cache only the one call would have hung.

In 2.1 a computation has a deadline, 30 seconds by default. Past it, the computation is no longer joined (temporal) or is abandoned (persistent): the next caller or refresh computes again, the late result is not stored, and a warning names the key. Callers already waiting keep waiting, exactly as they would without the cache. A required fill that misses its deadline fails startup instead of hanging it.

## Considered Options

- **Reject waiting callers after the deadline**: protects callers from a slow method, but a cache decorator would change what the method returns, and the method keeps running anyway since a promise cannot be cancelled. Timeouts belong to the application: its server, its clients, `AbortSignal`.
- **No default, opt in**: keeps 2.0 behavior exactly, but leaves the hang in place for everyone who has not met it yet. The default only changes anything for computations longer than 30 seconds.
- **A deadline on `Cache()`**: methods differ in duration far more than storages do, and `ttl` and `required` already live on the builders and decorators.
- **A deadline on storage calls**: bounding them stays the storage client's job (command timeout, no offline queue), as before.
