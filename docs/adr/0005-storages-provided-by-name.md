# Storages are provided to CacheModule by name

Decorators are built when their file is imported, so in 2.0 the storage had to exist before Nest did: a client built at module scope, outside dependency injection. Settings from `ConfigService` or a secrets manager could not be used, tests could not replace the storage with `overrideProvider`, and nothing could turn caching off.

In 2.1 `Cache({ storage: "main" })` refers to a storage by name, and `CacheModule.forRootAsync` builds it with a Nest factory. Internally each name is one stand-in storage per process, which `CacheModule` plugs the real one into when it is created and takes out last at shutdown, after the server has stopped; the engine, the declared keys and the persistent keys stay attached to the stand-in. Until a name is plugged, its methods run without caching and a warning names the key. A name used in the application but provided by no `forRootAsync` fails startup, since it can only be a typo. A factory returning `null` turns caching off.

## Considered Options

- **A storage getter** (`Cache({ storage: () => holder.current })`): the smallest change, but wiring it to dependency injection is left to every application.
- **A `DeferredStorage` to plug by hand**: explicit, but the same: the provider that plugs it and test replacement stay user code.
- **Memory until provided**: a bust done in memory would not reach the real storage once plugged, leaving stale data behind.
- **An error until provided**: every unit test that creates a service with `new` would need a storage.
- **A storage per application rather than per process**: decorators are module-level values shared by every application in the process; giving each its own would need the application to be known at call time, which a method call does not carry.
