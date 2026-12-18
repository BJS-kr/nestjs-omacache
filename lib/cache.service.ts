import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { DiscoveryService, MetadataScanner } from "@nestjs/core";
import { CacheMetadata } from "./cache";
import { CACHE } from "./constants";
import { CacheEngine } from "./engine";

type Wrapper = ReturnType<DiscoveryService["getProviders"]>[number];

interface PersistentMethod {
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

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner
  ) {
    // From here on a required key is this module's to fill, also for calls
    // made before the application has finished starting.
    CacheEngine.activeModules++;
  }

  async onApplicationBootstrap(): Promise<void> {
    const methods = this.persistentMethods();
    for (const { engine } of methods) this.engines.add(engine);

    try {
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
    if (this.counted) {
      this.counted = false;
      CacheEngine.activeModules--;
    }
  }

  private persistentMethods(): PersistentMethod[] {
    const wrappers: Wrapper[] = [
      ...this.discovery.getControllers(),
      ...this.discovery.getProviders(),
    ];
    const found: PersistentMethod[] = [];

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
        if (metadata?.kind !== "persistent") continue;
        found.push({
          engine: metadata.engine,
          key: metadata.key,
          instance: usable ? (instance as object) : undefined,
        });
      }
    }
    return found;
  }
}
