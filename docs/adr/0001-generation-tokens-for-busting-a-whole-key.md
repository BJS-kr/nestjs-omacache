# Generation tokens for busting a whole key

Busting every entry of a key used to rely on a list of that key's entries kept in the storage and rewritten on each call. The list grew without bound, because expired entries were never removed from it, and lost updates on asynchronous storages, which left stale entries behind after a bust. We replaced it with a generation token per key: every entry records the token that was current when it was created and is readable only while that token is still the key's current one, and busting the whole key replaces the token.

## Considered Options

- **Atomic set operations on the storage** (`addToSet` / `members` / `removeSet`): removes entries immediately, but more than doubles the storage contract and still needs separate cleanup of expired members.
- **Delete by prefix on the storage**: simple for in-memory storages, but forces a full key scan on Redis.

## Consequences

- Entries of an older generation are not deleted. They stay in the storage, unreadable, until they are overwritten or their ttl ends.
- Reading an entry also reads the key's token, so a hit costs two storage calls. They are made concurrently.
- If a key's token is lost (evicted or expired), a new one is issued and the key's entries are recomputed. This fails toward a miss, never toward a stale read.
- The keys written to the storage are internal. Application code cannot address an entry by a key it builds itself.
