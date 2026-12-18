import {
  Inject,
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from "@nestjs/common";
import { DiscoveryService, MetadataScanner } from "@nestjs/core";
import { CacheMetadata } from "./cache";
import { CACHE, PROVIDED_STORAGES } from "./constants";
import { CacheEngine } from "./engine";
import { providedStorage } from "./provided.storage";
import { ICacheStorage } from "./types";

type Wrapper = ReturnType<DiscoveryService["getProviders"]>[number];

interface DecoratedMethod {
  kind: CacheMetadata["kind"];
  engine: CacheEngine;
  key: string;
  /** Absent when the provider is created per request or per injection. */
  instance?: object;
}

/**
 * Fills persistent caches when the application starts, makes startup depend
 * on the required ones, and stops their refreshes when it closes.
 */
@Injectable()
export class CacheService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly engines = new Set<CacheEngine>();
  private counted = true;

  private readonly provided: Map<string, ICacheStorage | null>;

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    @Optional() @Inject(PROVIDED_STORAGES) provided?: Map<string, ICacheStorage | null>
  ) {
    // From here on a required key is this module's to fill, also for calls
    // made before the application has finished starting.
    CacheEngine.activeModules++;
    // Before any onApplicationBootstrap, so startup fills use these storages.
    this.provided = provided ?? new Map();
    for (const [name, storage] of this.provided) providedStorage(name).plug(storage);
  }

  async onApplicationBootstrap(): Promise<void> {
    const decorated = this.decoratedMethods();
    const methods = decorated.filter((method) => method.kind === "persistent");
    for (const { engine } of methods) this.engines.add(engine);

    try {
      for (const { engine } of decorated) {
        const name = engine.providedName;
        if (name !== undefined && !this.provided.has(name)) {
          throw new Error(
            `Storage "${name}" is used by Cache() but not provided to CacheModule.forRootAsync.`
          );
        }
      }

      for (const { engine, key, instance } of methods) {
        if (!instance && engine.persistent(key)?.required) {
          throw new Error(
            `Key "${key}" is required, but its provider is not statically scoped. It cannot be filled at startup.`
          );
        }
      }

      const required: Promise<unknown>[] = [];
      const bound = new Map<CacheEngine, Set<string>>();
      for (const { engine, key, instance } of methods) {
        if (!instance) continue;
        // one provider can be registered more than once
        const keys = bound.get(engine) ?? new Set<string>();
        bound.set(engine, keys);
        if (keys.has(key)) continue;
        keys.add(key);

        engine.bind(key, instance);
        if (engine.persistent(key)?.required) {
          required.push(
            engine.fillWithinDeadline(key).catch((cause) => {
              throw new Error(`Failed to fill required key "${key}" at startup.`, { cause });
            })
          );
        } else {
          void engine.fillLogged(key, "fillAtStartup");
        }
      }
      await Promise.all(required);
    } catch (error) {
      this.onModuleDestroy();
      throw error;
    }
  }

  onModuleDestroy(): void {
    for (const engine of this.engines) engine.release();
    // Only what this module plugged: another application may have plugged its own since.
    for (const [name, storage] of this.provided) providedStorage(name).unplug(storage);
    if (this.counted) {
      this.counted = false;
      CacheEngine.activeModules--;
    }
  }

  private decoratedMethods(): DecoratedMethod[] {
    const wrappers: Wrapper[] = [
      ...this.discovery.getControllers(),
      ...this.discovery.getProviders(),
    ];
    const found: DecoratedMethod[] = [];

    for (const wrapper of wrappers) {
      // For a transient provider `instance` is a placeholder whose constructor
      // never ran, even when its dependencies are static.
      const isStatic = wrapper.isDependencyTreeStatic() && !wrapper.isTransient;
      const instance: unknown = isStatic ? wrapper.instance : undefined;
      const usable = typeof instance === "object" && instance !== null;
      const prototype: unknown = usable
        ? Object.getPrototypeOf(instance)
        : (wrapper.metatype as { prototype?: unknown } | null | undefined)?.prototype;
      if (typeof prototype !== "object" || prototype === null) continue;

      for (const name of new Set(this.scanner.getAllMethodNames(prototype))) {
        const method: unknown = (prototype as Record<string, unknown>)[name];
        if (typeof method !== "function") continue;
        const metadata: CacheMetadata | undefined = Reflect.getMetadata(CACHE, method);
        if (!metadata) continue;
        found.push({
          kind: metadata.kind,
          engine: metadata.engine,
          key: metadata.key,
          instance: usable ? (instance as object) : undefined,
        });
      }
    }
    return found;
  }
}
