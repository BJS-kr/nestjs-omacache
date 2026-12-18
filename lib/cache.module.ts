import { DynamicModule, Module, ModuleMetadata, Provider } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { CacheService } from "./cache.service";
import { PROVIDED_STORAGES } from "./constants";
import { cacheStorageToken } from "./provided.storage";
import { ICacheStorage } from "./types";

/** Builds one storage. `null` turns caching off for its name. */
export interface CacheStorageFactory {
  inject?: any[];
  useFactory: (...args: any[]) => ICacheStorage | null | Promise<ICacheStorage | null>;
}

export interface CacheModuleAsyncOptions {
  /** Modules that export what the factories inject. */
  imports?: ModuleMetadata["imports"];
  /** Builds the storage named `"default"`. */
  useFactory?: CacheStorageFactory["useFactory"];
  /** What `useFactory` is given. */
  inject?: any[];
  /** Storages by the name given to `Cache({ storage: name })`. */
  storages?: Record<string, CacheStorageFactory>;
}

@Module({
  imports: [DiscoveryModule],
  providers: [CacheService],
})
export class CacheModule {
  /**
   * `CacheModule`, also providing the storages that `Cache({ storage: name })`
   * refers to by name. Each is a provider under `cacheStorageToken(name)`.
   */
  static forRootAsync(options: CacheModuleAsyncOptions): DynamicModule {
    const factories: Record<string, CacheStorageFactory> = { ...options.storages };
    if (options.useFactory) {
      factories.default = { inject: options.inject, useFactory: options.useFactory };
    }
    const names = Object.keys(factories);

    const storages: Provider[] = names.map((name) => ({
      provide: cacheStorageToken(name),
      inject: factories[name].inject ?? [],
      useFactory: factories[name].useFactory,
    }));
    const provided: Provider = {
      provide: PROVIDED_STORAGES,
      inject: names.map((name) => cacheStorageToken(name)),
      useFactory: (...built: unknown[]) =>
        new Map(
          names.map((name, i) => {
            const storage = built[i];
            if (storage === undefined) {
              throw new Error(
                `The factory of storage "${name}" returned undefined. Return a storage, or null to turn caching off.`
              );
            }
            return [name, storage as ICacheStorage | null];
          })
        ),
    };

    return {
      module: CacheModule,
      imports: [DiscoveryModule, ...(options.imports ?? [])],
      providers: [...storages, provided, CacheService],
    };
  }
}
