import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const controls = readFileSync("src/services/editor-controls.ts", "utf8");
const styles = readFileSync("styles.css", "utf8");

describe("mobile editor layout regression", () => {
  it("keeps controls outside CodeMirror's managed document geometry", () => {
    assert.doesNotMatch(controls, /editorSizer\.insertBefore\(panel, editorContent\)/);
    assert.match(controls, /view\.contentEl\.classList\.add\("echo-journal-mobile-editor-view"\)/);
  });

  it("does not force-collapse the mood controls when writing starts", () => {
    assert.doesNotMatch(controls, /beforeinput.*collapseForWriting|focusin.*collapseForWriting/);
  });

  it("gives the controls an independent contained touch scroller with non-overlapping actions", () => {
    assert.match(controls, /echo-journal__editor-body/);
    assert.match(styles, /\.is-mobile-docked\s+\.echo-journal__editor-body\s*\{[\s\S]*?overflow-y:\s*auto;[\s\S]*?overscroll-behavior-y:\s*contain;/);
    assert.match(styles, /touch-action:\s*pan-y/);
    assert.match(styles, /--echo-mobile-native-top-clearance/);
    assert.match(controls, /window\.visualViewport/);
    assert.match(controls, /event\.stopPropagation\(\)/);
    assert.doesNotMatch(controls, /containTouchGesture[\s\S]*?preventDefault\(\)/);
  });

  it("reserves space above Obsidian's native mobile toolbar", () => {
    assert.match(styles, /--echo-mobile-native-bottom-clearance/);
    assert.match(styles, /--mobile-navbar-height/);
    assert.match(styles, /--mobile-toolbar-height/);
    assert.match(styles, /\.view-content\.echo-journal:not\(\.echo-journal-editor-controls\)/);
    assert.match(styles, /max\(var\(--mobile-navbar-height, 0px\), var\(--mobile-toolbar-height, 0px\), 84px\)/);
    assert.match(styles, /safe-area-inset-bottom/);
    assert.match(styles, /scroll-padding-block-end:\s*calc\(24px \+ var\(--echo-mobile-native-bottom-clearance\)\)/);
    assert.match(styles, /\.is-mobile-docked\s+\.echo-journal__editor-actions\s*\{[\s\S]*?flex:\s*0 0 auto;/);
  });
});
