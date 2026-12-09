# Kind chosen by builder method, with the `kind` option kept as a deprecated form

Every decorator used to name its kind in its options (`kind: 'temporal'`), which repeated at each call site and forced defaults for different kinds into one shared bag. In 2.0 the value returned by `Cache({ storage })` offers `temporal()`, `persistent()` and `bust()`, each returning a decorator fixed to that kind and taking that kind's defaults (`ttl` for temporal, `required` for persistent); options given on an individual decorator override them.

The same value stays callable with a `kind` option, marked deprecated, so that upgrading from 1.x only requires changing the storage implementation. The deprecated form is to be removed in 3.0.

## Considered Options

- **Builder methods only**: one way to do things, but every decorator in every application has to be rewritten to upgrade.
- **Defaults on the factory** (`Cache({ storage, defaults })`): keeps one decorator per storage, but mixes options that only apply to one kind and leaves `kind` repeated everywhere.
