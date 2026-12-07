import { test, expect } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("iPhone keyboard flow keeps controls independently reachable", async ({ page }) => {
  await page.goto(pathToFileURL(resolve("test-harness/mobile-editor-simulator.html")).href);
  const panel = page.locator(".echo-journal-editor-controls");
  const editorScroller = page.locator(".cm-scroller");
  const editor = page.getByRole("textbox", { name: "日记正文" });
  const save = page.getByRole("button", { name: "保存日记" });

  await editor.click();
  await editor.pressSequentially(" 今天完成了移动端滚动结构复测。", { delay: 5 });
  await expect(page.locator("body")).toHaveClass(/keyboard-open/);

  const panelBox = await panel.boundingBox();
  const saveBox = await save.boundingBox();
  expect(panelBox).not.toBeNull();
  expect(saveBox).not.toBeNull();
  expect(panelBox.y).toBeGreaterThanOrEqual(0);
  expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(526);

  await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const editorBefore = await editorScroller.evaluate((element) => element.scrollTop);
  const panelBefore = await panel.evaluate((element) => element.scrollTop);
  expect(panelBefore).toBeGreaterThan(0);

  const box = await panel.boundingBox();
  const client = await page.context().newCDPSession(page);
  const x = Math.round(box.x + box.width / 2);
  const startY = Math.round(box.y + Math.min(box.height - 24, 190));
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: startY }] });
  for (const y of [startY + 35, startY + 70, startY + 105]) {
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
  }
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  await expect.poll(() => panel.evaluate((element) => element.scrollTop)).toBeLessThan(panelBefore);
  expect(await editorScroller.evaluate((element) => element.scrollTop)).toBe(editorBefore);
  await expect(page.locator("body")).toHaveAttribute("data-gesture-escapes", "0");
  await page.getByLabel("愤怒").check();
  await expect(page.locator("input[value='愤怒']")).toBeChecked();
  await save.click();
  await expect(page.locator("body")).toHaveAttribute("data-saved", "true");
});

test("historical check-in modal supports multi-select without mobile overflow", async ({ page }) => {
  await page.goto(pathToFileURL(resolve("test-harness/habit-history-mobile-simulator.html")).href);
  await expect(page.locator(".echo-journal__habit-history-modal")).toBeVisible();
  const metrics = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
  await page.getByRole("gridcell", { name: "2026-09-03：未打卡" }).click();
  await page.getByRole("gridcell", { name: "2026-09-17：未打卡" }).click();
  await expect(page.locator("[data-pending]")).toHaveText("有 2 项尚未保存的修改");
  await expect(page.getByRole("gridcell", { name: "2026-09-19：未打卡" })).toBeDisabled();
  const target = page.getByRole("gridcell", { name: "2026-09-03：未打卡" });
  const box = await target.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await page.getByRole("button", { name: "保存修改" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-saved", /2026-09-03/);
});

test("past-date backfill action scrolls fully above Obsidian mobile toolbar", async ({ page }) => {
  await page.goto(pathToFileURL(resolve("test-harness/mobile-home-backfill-simulator.html")).href);
  const content = page.locator(".view-content.echo-journal");
  const backfill = page.getByRole("button", { name: "补写日记" });
  const toolbar = page.locator(".sim-native-bottom");

  await content.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  const [buttonBox, toolbarBox] = await Promise.all([backfill.boundingBox(), toolbar.boundingBox()]);
  expect(buttonBox).not.toBeNull();
  expect(toolbarBox).not.toBeNull();
  expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(toolbarBox.y);
  await backfill.click();
  await expect(page.locator("body")).toHaveAttribute("data-backfill-opened", "true");
});

test("data health center remains operable at 360px and equivalent 200% zoom", async ({ page }) => {
  const evidenceDir = resolve("docs/data-health/mobile-simulation-evidence");
  await mkdir(evidenceDir, { recursive: true });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(pathToFileURL(resolve("test-harness/health-diagnostics-mobile-simulator.html")).href);
  const rootMetrics = () => page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
  expect((await rootMetrics()).scrollWidth).toBeLessThanOrEqual((await rootMetrics()).clientWidth);
  const run = page.getByRole("button", { name: "运行数据检查" });
  const runBox = await run.boundingBox();
  expect(runBox.height).toBeGreaterThanOrEqual(44);
  await run.focus();
  await expect(run).toBeFocused();
  await run.press("Enter");
  await expect(page.getByText("数据检查已完成", { exact: true }).first()).toBeVisible();
  const issue = page.locator(".echo-journal__health-issue");
  await issue.locator("summary").click();
  await expect(page.getByRole("button", { name: "打开文件" }).first()).toBeVisible();
  await page.screenshot({ path: resolve(evidenceDir, "health-completed-zh-dark-simulator-360-100.png"), fullPage: true });
  await page.getByRole("button", { name: "导出脱敏诊断报告" }).click();
  await expect(page.getByRole("dialog", { name: "导出诊断报告" })).toBeVisible();
  await page.screenshot({ path: resolve(evidenceDir, "health-export-confirm-zh-dark-simulator-360-100.png"), fullPage: true });
  await page.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("button", { name: "导出脱敏诊断报告" })).toBeFocused();

  await page.setViewportSize({ width: 720, height: 1000 });
  await page.evaluate(() => { document.body.style.zoom = "2"; });
  const zoomMetrics = await rootMetrics();
  expect(zoomMetrics.scrollWidth).toBeLessThanOrEqual(zoomMetrics.clientWidth);
  await page.screenshot({ path: resolve(evidenceDir, "health-completed-zh-dark-simulator-360-equivalent-200.png"), fullPage: true });
});
