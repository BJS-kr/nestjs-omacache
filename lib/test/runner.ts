import { readdirSync } from "node:fs";
import { join } from "node:path";
import { run } from "node:test";
import { tap } from "node:test/reporters";

const files = readdirSync(__dirname)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => join(__dirname, name));

run({ files, concurrency: 1 })
  .on("test:fail", () => {
    process.exitCode = 1;
  })
  .compose(tap)
  .pipe(process.stdout);
