import { run } from "node:test";
import { tap } from "node:test/reporters";

run({ files: ["lib/test/in-memory.e2e.test.ts"] })
  .on("test:fail", () => {
    process.exitCode = 1;
  })
  .compose(tap)
  .pipe(process.stdout);
