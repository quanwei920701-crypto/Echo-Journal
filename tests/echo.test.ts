import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EchoService } from "../src/services/echo-service";
import { DEFAULT_SETTINGS } from "../src/services/settings";
import { entry } from "./fixtures";

describe("explainable echoes", () => {
  const base = entry("2026-09-12", "calm", { tags: ["private"], links: ["回响日记/2026/2026-09-10.md"] });
  const sameMood = entry("2026-09-11", "calm");
  const linked = entry("2026-09-10", "happy");
  const tagged = entry("2026-09-09", "happy", { tags: ["private"] });
  const anniversary = entry("2025-09-12", "angry");
  const journals = { listEntries: async () => [anniversary, tagged, linked, sameMood, base] };
  const service = new EchoService(journals as never, () => DEFAULT_SETTINGS);
  it("matches a fixed mood id and excludes the base", async () => {
    assert.deepEqual((await service.find(base, "mood")).map((item) => item.date), ["2026-09-11"]);
  });
  it("matches same month and day in other years", async () => {
    assert.deepEqual((await service.find(base, "anniversary")).map((item) => item.date), ["2025-09-12"]);
  });
  it("matches shared tags or direct journal links and sorts newest first", async () => {
    assert.deepEqual((await service.find(base, "super")).map((item) => item.date), ["2026-09-10", "2026-09-09"]);
  });
  it("returns no hidden data when a switch is off", async () => {
    const disabled = new EchoService(journals as never, () => ({ ...DEFAULT_SETTINGS, superEchoEnabled: false }));
    assert.deepEqual(await disabled.find(base, "super"), []);
  });
});
