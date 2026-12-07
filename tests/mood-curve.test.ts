import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMonotoneCurve, type CurveSegment } from "../src/domain/mood-curve";

function cubic(segment: CurveSegment, t: number): number {
  const inverse = 1 - t;
  return inverse ** 3 * segment.start.y
    + 3 * inverse ** 2 * t * segment.control1.y
    + 3 * inverse * t ** 2 * segment.control2.y
    + t ** 3 * segment.end.y;
}

describe("W1 shape-preserving curve", () => {
  it("uses smooth cubic segments without step commands", () => {
    const geometry = buildMonotoneCurve([{ x: 0, y: 30 }, { x: 10, y: 0 }, { x: 20, y: 70 }, { x: 30, y: 30 }], 30);
    assert.match(geometry.path, / C /);
    assert.doesNotMatch(geometry.path, /[HV]/);
    assert.equal(geometry.segments.length, 3);
    assert.match(geometry.areaPath, /L 30,30 L 0,30 Z$/);
  });

  it("never overshoots the endpoint range during excited-angry switching", () => {
    const geometry = buildMonotoneCurve(Array.from({ length: 30 }, (_, index) => ({ x: index, y: index % 2 ? 70 : 0 })), 30);
    for (const segment of geometry.segments) {
      const low = Math.min(segment.start.y, segment.end.y);
      const high = Math.max(segment.start.y, segment.end.y);
      for (let step = 0; step <= 20; step += 1) {
        const value = cubic(segment, step / 20);
        assert.ok(value >= low - 1e-8 && value <= high + 1e-8, `${value} outside ${low}..${high}`);
      }
    }
  });
});
