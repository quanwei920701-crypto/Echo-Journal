import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QuickJournalProtocolService } from "../src/services/protocol-service";

describe("native quick journal protocol", () => {
  it("routes the URL action through the same write-today operation", async () => {
    let opened = 0;
    const service = new QuickJournalProtocolService({
      isSetupComplete: () => true, openSetup: () => undefined,
      openToday: async () => { opened += 1; }, unknownAction: () => undefined,
    });
    await service.handle({ action: "write-today" });
    await service.writeToday();
    assert.equal(opened, 2);
  });

  it("rejects unknown or malformed actions without writing", async () => {
    let opened = 0; let unknown = 0;
    const service = new QuickJournalProtocolService({
      isSetupComplete: () => true, openSetup: () => undefined,
      openToday: async () => { opened += 1; }, unknownAction: () => { unknown += 1; },
    });
    await service.handle({ action: "unknown" });
    await service.handle({});
    assert.equal(opened, 0); assert.equal(unknown, 2);
  });

  it("opens setup instead of creating data before onboarding", async () => {
    let setup = 0; let opened = 0;
    const service = new QuickJournalProtocolService({
      isSetupComplete: () => false, openSetup: () => { setup += 1; },
      openToday: async () => { opened += 1; }, unknownAction: () => undefined,
    });
    await service.handle({ action: "write-today" });
    assert.equal(setup, 1); assert.equal(opened, 0);
  });

  it("deduplicates concurrent system dispatches", async () => {
    let opened = 0; let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const service = new QuickJournalProtocolService({
      isSetupComplete: () => true, openSetup: () => undefined,
      openToday: () => { opened += 1; return pending; }, unknownAction: () => undefined,
    });
    const first = service.handle({ action: "write-today" });
    const second = service.handle({ action: "write-today" });
    assert.equal(opened, 1);
    release(); await Promise.all([first, second]);
  });
});
