import { afterEach, beforeEach, describe, it } from "node:test";
import { deepEqual, equal, match } from "node:assert/strict";
import { FailureLog, failureMessage } from "../logger";
import { RecordedLogs, recordLogs } from "./support/recording-logger";

describe("failureMessage", () => {
  it("states each failure neutrally with at most one consequence", () => {
    equal(
      failureMessage("read", "user"),
      'Failed to read key "user" from the storage. The original method was called instead.'
    );
    equal(
      failureMessage("store", "user"),
      'Failed to store an entry of key "user". The next call may run the original method again.'
    );
    equal(
      failureMessage("bust", "user"),
      'Failed to bust key "user". Its entries may be served stale until their ttl ends.'
    );
    equal(
      failureMessage("bustPersistent", "config"),
      'Failed to bust key "config". Its entries may be served stale until it is refreshed or busted again.'
    );
    equal(
      failureMessage("refresh", "config"),
      'Failed to refresh key "config". The previous value is still served.'
    );
    equal(
      failureMessage("fillAtStartup", "config"),
      'Failed to fill key "config" at startup. It may be filled on the next call.'
    );
    equal(
      failureMessage("refillAfterBust", "config"),
      'Failed to refill key "config" after a bust. It may be filled on the next call.'
    );
    equal(
      failureMessage("requiredWithoutModule", "config"),
      'Key "config" is required, but CacheModule is not imported. It was not filled at startup.'
    );
  });
});

describe("FailureLog", () => {
  let logs: RecordedLogs;
  let now = 0;
  let log: FailureLog;

  beforeEach(() => {
    logs = recordLogs();
    now = 1_000_000;
    log = new FailureLog(() => now);
  });
  afterEach(() => logs.restore());

  it("logs a failure with the stack of its cause", () => {
    const cause = new Error("ECONNRESET");
    log.report("read", "user", cause);

    deepEqual(logs.errors, [failureMessage("read", "user")]);
    match(logs.stacks[0] ?? "", /ECONNRESET/);
  });

  it("logs a failure whose cause is not an error", () => {
    log.report("store", "user", "boom");

    deepEqual(logs.errors, [failureMessage("store", "user")]);
    match(logs.stacks[0] ?? "", /boom/);
  });

  it("logs the same failure of the same key once per 10 seconds and says how many it left out", () => {
    log.report("read", "user", new Error("1"));
    now += 3_000;
    log.report("read", "user", new Error("2"));
    now += 3_000;
    log.report("read", "user", new Error("3"));
    equal(logs.errors.length, 1);

    now += 4_001;
    log.report("read", "user", new Error("4"));

    deepEqual(logs.errors, [
      failureMessage("read", "user"),
      `${failureMessage("read", "user")} (2 similar failures were not logged.)`,
    ]);
  });

  it("words a single left-out failure in the singular", () => {
    log.report("read", "user", new Error("1"));
    now += 3_000;
    log.report("read", "user", new Error("2"));
    now += 7_001;
    log.report("read", "user", new Error("3"));

    equal(logs.errors[1], `${failureMessage("read", "user")} (1 similar failure was not logged.)`);
  });

  it("does not mention left-out failures when there were none", () => {
    log.report("read", "user", new Error("1"));
    now += 10_001;
    log.report("read", "user", new Error("2"));

    deepEqual(logs.errors, [failureMessage("read", "user"), failureMessage("read", "user")]);
  });

  it("counts different keys and different failures separately", () => {
    log.report("read", "user", new Error());
    log.report("read", "feed", new Error());
    log.report("store", "user", new Error());

    deepEqual(logs.errors, [
      failureMessage("read", "user"),
      failureMessage("read", "feed"),
      failureMessage("store", "user"),
    ]);
  });

  it("never leaves out a failed bust", () => {
    for (let i = 0; i < 5; i++) log.report("bust", "user", new Error());
    for (let i = 0; i < 5; i++) log.report("bustPersistent", "config", new Error());

    equal(logs.errors.length, 10);
  });

  it("logs a required key without the module as a warning", () => {
    log.report("requiredWithoutModule", "config");

    deepEqual(logs.warnings, [failureMessage("requiredWithoutModule", "config")]);
    deepEqual(logs.errors, []);
  });
});
