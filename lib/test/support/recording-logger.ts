import { Logger, LoggerService } from "@nestjs/common";

export interface RecordedLogs {
  errors: string[];
  /** Second argument given to `error`, normally the stack of the cause. */
  stacks: (string | undefined)[];
  warnings: string[];
  /** For Nest's testing module, which installs a logger of its own unless given one. */
  sink: LoggerService;
  restore(): void;
}

/** Routes everything written through Nest's `Logger` into arrays. */
export const recordLogs = (): RecordedLogs => {
  const errors: string[] = [];
  const stacks: (string | undefined)[] = [];
  const warnings: string[] = [];
  const logs = { errors, stacks, warnings };
  const sink: LoggerService = {
    log: () => {},
    debug: () => {},
    verbose: () => {},
    warn: (message: unknown) => void logs.warnings.push(String(message)),
    error: (message: unknown, stack?: unknown) => {
      logs.errors.push(String(message));
      logs.stacks.push(typeof stack === "string" ? stack : undefined);
    },
  };
  Logger.overrideLogger(sink);
  return {
    ...logs,
    sink,
    restore: () => Logger.overrideLogger(new Logger() as unknown as LoggerService),
  };
};
