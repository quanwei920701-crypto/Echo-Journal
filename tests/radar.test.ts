import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { radarDisplayMax, radarPoint, radarRadius } from "../src/domain/radar";

describe("R5 adaptive radar geometry", () => {
  it("selects the first discrete ceiling that contains the current maximum", () => {
    assert.equal(radarDisplayMax([12.5]), 25);
    assert.equal(radarDisplayMax([16.7]), 25);
    assert.equal(radarDisplayMax([25]), 25);
    assert.equal(radarDisplayMax([25.1]), 50);
    assert.equal(radarDisplayMax([33.3]), 50);
    assert.equal(radarDisplayMax([50]), 50);
    assert.equal(radarDisplayMax([50.1]), 75);
    assert.equal(radarDisplayMax([66.7]), 75);
    assert.equal(radarDisplayMax([75]), 75);
    assert.equal(radarDisplayMax([75.1]), 100);
    assert.equal(radarDisplayMax([100]), 100);
  });

  it("uses a shared ceiling that also contains the previous comparison period", () => {
    assert.equal(radarDisplayMax([50], [66.7]), 75);
    assert.equal(radarDisplayMax([25], [50]), 50);
    assert.equal(radarDisplayMax([50], []), 50);
  });

  it("keeps the empty fallback stable and ignores negative values", () => {
    assert.equal(radarDisplayMax([]), 100);
    assert.equal(radarDisplayMax([0, 0], [0]), 100);
    assert.equal(radarDisplayMax([-10], [-1]), 100);
  });

  it("maps true percentages onto the selected display radius", () => {
    assert.equal(radarRadius(0, 150, 25), 0);
    assert.ok(Math.abs(radarRadius(16.7, 150, 25) - 100.2) < 0.0001);
    assert.equal(radarRadius(25, 150, 50), 75);
    assert.ok(Math.abs(radarRadius(33.3, 150, 50) - 99.9) < 0.0001);
    assert.equal(radarRadius(50, 150, 50), 150);
    assert.ok(Math.abs(radarRadius(66.7, 150, 75) - 133.4) < 0.0001);
    assert.equal(radarRadius(75, 150, 75), 150);
    assert.equal(radarRadius(100, 150, 100), 150);
    assert.equal(radarRadius(140, 150, 100), 150);
    assert.deepEqual(radarPoint(2, 50, 220, 150, 50), [370, 220]);
  });
});
