import { Logger } from "@nestjs/common";

export type FailureKind =
  | "read"
  | "store"
  | "bust"
  | "bustPersistent"
  | "refresh"
  | "fillAtStartup"
  | "refillAfterBust"
  | "requiredWithoutModule"
  | "deadline"
  | "notProvided"
  | "notProvidedBust";

const MESSAGES: Record<FailureKind, (key: string, storage?: string) => string> = {
  read: (key) =>
    `Failed to read key "${key}" from the storage. The original method was called instead.`,
  store: (key) =>
    `Failed to store an entry of key "${key}". The next call may run the original method again.`,
  bust: (key) =>
    `Failed to bust key "${key}". Its entries may be served stale until their ttl ends.`,
  bustPersistent: (key) =>
    `Failed to bust key "${key}". Its entries may be served stale until it is refreshed or busted again.`,
  refresh: (key) => `Failed to refresh key "${key}". The previous value is still served.`,
  fillAtStartup: (key) =>
    `Failed to fill key "${key}" at startup. It may be filled on the next call.`,
  refillAfterBust: (key) =>
    `Failed to refill key "${key}" after a bust. It may be filled on the next call.`,
  deadline: (key) =>
    `Key "${key}" has been computing for longer than its deadline. New callers compute again; callers already waiting keep waiting.`,
  notProvided: (key, storage) =>
    `Key "${key}" uses storage "${storage}", which is not provided yet. The original method was called without caching.`,
  notProvidedBust: (key, storage) =>
    `Key "${key}" uses storage "${storage}", which is not provided yet. The bust was skipped.`,
  requiredWithoutModule: (key) =>
    `Key "${key}" is required, but CacheModule is not imported. It was not filled at startup.`,
};

export const failureMessage = (kind: FailureKind, key: string, storage?: string) =>
  MESSAGES[kind](key, storage);

/** A failed bust can leave stale data behind, so every one of them is logged. */
const ALWAYS_LOGGED: ReadonlySet<FailureKind> = new Set<FailureKind>(["bust", "bustPersistent"]);

const QUIET_PERIOD = 10_000;

const describeCause = (cause: unknown): string | undefined => {
  if (cause === undefined) return undefined;
  if (cause instanceof Error) return cause.stack ?? String(cause);
  return String(cause);
};

/**
 * Reports cache failures through Nest's logger. While a storage is down the
 * same failure repeats on every call, so repeats of one failure on one key
 * are left out for a while and counted instead.
 */
export class FailureLog {
  private readonly logger = new Logger("Omacache");
  private readonly recent = new Map<string, { loggedAt: number; leftOut: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  report(kind: FailureKind, key: string, cause?: unknown, storage?: string): void {
    let message = failureMessage(kind, key, storage);

    if (!ALWAYS_LOGGED.has(kind)) {
      const id = `${kind}\u0000${key}`;
      const last = this.recent.get(id);
      const now = this.now();

      if (last && now - last.loggedAt <= QUIET_PERIOD) {
        last.leftOut++;
        return;
      }
      if (last?.leftOut) {
        message +=
          last.leftOut === 1
            ? " (1 similar failure was not logged.)"
            : ` (${last.leftOut} similar failures were not logged.)`;
      }
      this.recent.set(id, { loggedAt: now, leftOut: 0 });
    }

    if (kind === "requiredWithoutModule" || kind === "deadline" || kind === "notProvided" || kind === "notProvidedBust") {
      this.logger.warn(message);
    } else {
      this.logger.error(message, describeCause(cause));
    }
  }
}
