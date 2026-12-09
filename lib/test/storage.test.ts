import { describe, it } from "node:test";
import { deepEqual, equal, ok } from "node:assert/strict";
import { DefaultStorage } from "../default.storage";
import { redisRequired, redisUrl, storageFixtures } from "./support/storages";
import { sleep } from "./support/util";

it("has a Redis to test against when one is required", () => {
  ok(
    !redisRequired || !!redisUrl,
    "REDIS_URL is not set. In CI the Redis storages must be tested; start one and set REDIS_URL."
  );
});

for (const fixture of storageFixtures) {
  describe(`storage contract: ${fixture.name}`, () => {
    it("reports an unknown key as null or undefined", async () => {
      const { storage, close } = await fixture.open();
      try {
        equal((await storage.get("missing")) == null, true);
      } finally {
        await close();
      }
    });

    it("returns what was stored", async () => {
      const { storage, close } = await fixture.open();
      try {
        await storage.set("object", { v: { name: "a", tags: [1, 2] }, g: "token" });
        await storage.set("string", "token");
        await storage.set("null-result", { v: null, g: "token" });
        await storage.set("empty", {});

        deepEqual(await storage.get("object"), { v: { name: "a", tags: [1, 2] }, g: "token" });
        equal(await storage.get("string"), "token");
        deepEqual(await storage.get("null-result"), { v: null, g: "token" });
        deepEqual(await storage.get("empty"), {});
      } finally {
        await close();
      }
    });

    it("replaces a stored value", async () => {
      const { storage, close } = await fixture.open();
      try {
        await storage.set("k", "one");
        await storage.set("k", "two");
        equal(await storage.get("k"), "two");
      } finally {
        await close();
      }
    });

    it("forgets a value once its ttl ends, and keeps one without ttl", async () => {
      const { storage, close } = await fixture.open();
      try {
        await storage.set("short", "v", 50);
        await storage.set("forever", "v");
        equal(await storage.get("short"), "v");

        await sleep(200);

        equal((await storage.get("short")) == null, true);
        equal(await storage.get("forever"), "v");
      } finally {
        await close();
      }
    });

    it("deletes a value, and deleting an unknown key is not an error", async () => {
      const { storage, close } = await fixture.open();
      try {
        await storage.set("k", "v");
        await storage.delete("k");
        await storage.delete("never-stored");
        equal((await storage.get("k")) == null, true);
      } finally {
        await close();
      }
    });
  });
}

describe("DefaultStorage", () => {
  it("evicts the least recently used value beyond its maximum", () => {
    const storage = new DefaultStorage(2);
    storage.set("a", 1);
    storage.set("b", 2);
    storage.get("a");
    storage.set("c", 3);

    equal(storage.get("a"), 1);
    equal(storage.get("b"), undefined);
    equal(storage.get("c"), 3);
  });

  it("answers has and clears everything", () => {
    const storage = new DefaultStorage();
    storage.set("a", 1);
    equal(storage.has("a"), true);
    equal(storage.has("b"), false);

    storage.clear();

    equal(storage.has("a"), false);
  });
});
