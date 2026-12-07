import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_MOODS, MOOD_COLOR_CHOICES, MOOD_ICON_CHOICES, normalizeMoods } from "../src/domain/moods";

describe("mood appearance", () => {
  it("keeps the eight mood ids in their fixed product order", () => {
    const reversed = [...DEFAULT_MOODS].reverse().map((mood, order) => ({ ...mood, order }));
    assert.deepEqual(normalizeMoods(reversed).map((mood) => mood.id), DEFAULT_MOODS.map((mood) => mood.id));
  });

  it("offers an expanded offline icon and color palette", () => {
    assert.ok(MOOD_ICON_CHOICES.length >= 20);
    assert.ok(MOOD_COLOR_CHOICES.length >= 16);
  });
});
