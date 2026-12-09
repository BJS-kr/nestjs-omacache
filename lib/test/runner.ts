import { readdirSync } from "node:fs";
import { join } from "node:path";
import { run } from "node:test";
import { tap } from "node:test/reporters";

// npm test -- <part of a file name> runs only the matching files
const only = process.argv.slice(2);

const files = readdirSync(__dirname)
  .filter((name) => name.endsWith(".test.ts"))
  .filter((name) => !only.length || only.some((part) => name.includes(part)))
  .sort()
  .map((name) => join(__dirname, name));

run({ files, concurrency: 1 })
  .on("test:fail", () => {
    process.exitCode = 1;
  })
  .compose(tap)
  .pipe(process.stdout);
