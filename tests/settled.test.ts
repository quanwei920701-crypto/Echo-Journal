import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collectSettled } from "../src/domain/settled";

describe("settled journal batch", () => {
  it("keeps readable records when another file fails", async () => {
    const failure = new Error("invalid YAML");
    const result = await collectSettled([
      Promise.resolve("2026-09-01"),
      Promise.reject(failure),
      Promise.resolve(null),
      Promise.resolve("2026-09-03"),
    ]);

    assert.deepEqual(result.values, ["2026-09-01", "2026-09-03"]);
    assert.deepEqual(result.failures, [{ index: 1, reason: failure }]);
  });
});
