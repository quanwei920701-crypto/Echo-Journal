import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const harness = `file:///${path.join(root, "test-harness", "report-0.5-simulator.html").replaceAll("\\", "/")}`;
const output = path.join(root, "docs", "ui-optimization", "verification-screenshots", "0.5.0-rc6-simulator");
const widths = [1440, 1024, 768, 390, 360];

async function assertPageFits(page) {
  const dimensions = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(dimensions.scrollWidth, JSON.stringify(dimensions)).toBeLessThanOrEqual(dimensions.clientWidth);
  await expect(page.locator("#width")).toHaveText(String(dimensions.innerWidth));
}

async function assertRadarScaleClear(page) {
  const chart = page.locator(".echo-journal__radar-chart");
  if (await chart.count() === 0) return;
  const overlaps = await chart.evaluate((node) => {
    const marker = node.querySelector(".echo-journal__radar-scale").getBoundingClientRect();
    return [...node.querySelectorAll(".echo-journal__radar-label")].some((label) => {
      const box = label.getBoundingClientRect();
      return marker.left < box.right && marker.right > box.left && marker.top < box.bottom && marker.bottom > box.top;
    });
  });
  expect(overlaps).toBe(false);
}

async function assertTimelineDensity(page) {
  const result = await page.locator(".echo-journal__timeline-card").evaluate((card) => {
    const svg = card.querySelector("svg");
    const pointCount = Number(svg.dataset.timelinePoints);
    const width = card.querySelector(".echo-journal__timeline-plot-inner").clientWidth;
    const expected = pointCount <= 1 || width / (pointCount - 1) >= 10 ? "roomy" : "dense";
    return {
      expected,
      actual: svg.dataset.timelineDensity,
      recorded: card.querySelectorAll(".echo-journal__timeline-point.is-recorded").length,
      missing: card.querySelectorAll(".echo-journal__timeline-point.is-persistent-missing").length,
      focusProxies: card.querySelectorAll(".echo-journal__timeline-point.is-focus-proxy").length,
    };
  });
  expect(result.actual).toBe(result.expected);
  expect(result.focusProxies).toBe(1);
  if (result.expected === "dense") expect(result.missing).toBe(0);
  else expect(result.missing).toBeGreaterThan(0);
}

for (const pageName of ["mood", "habit"]) {
  for (const width of widths) {
    for (const theme of ["light", "dark"]) {
      for (const comparison of pageName === "mood" ? [false, true] : [false]) {
        const lang = width === 390 || width === 1024 ? "en" : "zh";
        test(`${pageName} ${width}px ${theme} ${lang} comparison=${comparison} has no page overflow`, async ({ page }) => {
          await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
          const state = pageName === "habit" && width === 1440 ? "five" : pageName === "mood" ? "device" : "normal";
          await page.goto(`${harness}?page=${pageName}&theme=${theme}&lang=${lang}&state=${state}&compare=${comparison ? "1" : "0"}&preset=last30`);
          await assertPageFits(page);
          if (pageName === "habit") {
            await expect(page.locator(".echo-journal__heatmap-grid-v5").first()).toBeVisible();
            await expect(page.locator(".echo-journal__heatmap-day").first()).not.toContainText(/[✓○×•—]/);
          } else {
            await expect(page.locator(".echo-journal__timeline-card")).toBeVisible();
            await expect(page.locator(".echo-journal__timeline-card svg")).toHaveAttribute("data-timeline-points", "30");
            await assertTimelineDensity(page);
            await expect(page.locator(".echo-journal__timeline-band")).toHaveCount(8);
            expect(await page.locator(".echo-journal__timeline-card").evaluate((node) => node.previousElementSibling?.classList.contains("echo-journal__coverage"))).toBe(true);
            await expect(page.locator(".echo-journal__radar-chart svg")).toHaveAttribute("role", "img");
            await expect(page.locator(".echo-journal__radar-table thead")).toBeVisible();
            await expect(page.locator(".echo-journal__comparison-table")).toHaveCount(0);
            await expect(page.locator(".echo-journal__radar-chart svg")).toHaveAttribute("data-current-values", "0,16.7,33.3,0,0,50,0,0");
            await expect(page.locator(".echo-journal__radar-chart svg")).toHaveAttribute("data-radar-display-max", "50");
            await expect(page.locator(".echo-journal__radar-scale")).toHaveText(lang === "zh" ? "上限 50%" : "Max 50%");
            await assertRadarScaleClear(page);
            await expect(page.locator(".echo-journal__radar-period.is-previous")).toHaveCount(comparison ? 1 : 0);
            await expect(page.locator(".echo-journal__radar-legend .is-previous")).toHaveCount(comparison ? 1 : 0);
            if (comparison) {
              await expect(page.locator(".echo-journal__radar-table")).not.toContainText(/\bpp\b/i);
              await expect(page.locator(".echo-journal__radar-table thead")).toContainText(lang === "zh" ? "本期占比" : "Current share");
              await expect(page.locator(".echo-journal__radar-heading .echo-journal__compare-toggle")).toBeVisible();
            }
          }
          const mode = pageName === "mood" ? (comparison ? "compare" : "current") : "normal";
          await page.screenshot({ path: path.join(output, `${pageName}-${mode}-${theme}-${lang}-${width}-100-rc6-simulator.png`), fullPage: true });
        });
      }
    }
  }
}

for (const [pageName, states] of [["mood", ["empty", "insufficient", "single", "eight", "long", "loading", "error"]], ["habit", ["archived", "loading", "error"]]]) {
  for (const state of states) {
    test(`${pageName} exceptional state ${state}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${harness}?page=${pageName}&theme=dark&lang=zh&state=${state}`);
      await assertPageFits(page);
      if (pageName === "mood" && ["insufficient", "single"].includes(state)) {
        await expect(page.locator(".echo-journal__radar-period.is-current")).toHaveCount(0);
        expect(await page.locator(".echo-journal__radar-point.is-current").count()).toBeGreaterThan(0);
      }
      if (pageName === "mood" && state === "eight") await expect(page.locator(".echo-journal__radar-period.is-current")).toHaveCount(1);
      if (pageName === "mood" && state === "empty") {
        await expect(page.locator(".echo-journal__timeline-card svg")).toHaveAttribute("data-timeline-density", "dense");
        await expect(page.locator(".echo-journal__timeline-point.is-persistent-missing")).toHaveCount(0);
        await expect(page.locator(".echo-journal__timeline-point.is-focus-proxy")).toHaveCount(1);
      }
      if (pageName === "mood") await assertRadarScaleClear(page);
      await page.screenshot({ path: path.join(output, `${pageName}-${state}-dark-zh-390-100-rc6-simulator.png`), fullPage: true });
    });
  }
}

test("custom palette and high contrast theme retain semantic table and grid", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${harness}?page=mood&theme=contrast&lang=en&state=device&palette=mood`);
  await assertPageFits(page);
  await expect(page.locator(".echo-journal__radar-chart svg")).toHaveClass(/is-custom-palette/);
  await expect(page.locator(".echo-journal__radar-table thead")).toBeVisible();
  await page.screenshot({ path: path.join(output, "mood-current-contrast-en-390-100-rc6-simulator.png"), fullPage: true });
});

test("equivalent 200 percent narrow viewport remains usable", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 900 });
  await page.goto(`${harness}?page=mood&theme=light&lang=en&state=device`);
  await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
  await assertPageFits(page);
  await page.screenshot({ path: path.join(output, "mood-current-light-en-720-200-rc6-simulator.png"), fullPage: true });
});

const selectedRanges = {
  last7: { count: 7, range: "2026-09-17 — 2026-09-23" },
  last30: { count: 30, range: "2026-08-25 — 2026-09-23" },
  month: { count: 23, range: "2026-09-01 — 2026-09-23" },
  year: { count: 266, range: "2026-01-01 — 2026-09-23" },
  custom: { count: 20, range: "2025-12-20 — 2026-01-08" },
  single: { count: 1, range: "2026-09-23 — 2026-09-23" },
};

for (const [preset, expected] of Object.entries(selectedRanges)) {
  test(`W1 follows ${preset} selected range with dynamic ticks`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${harness}?page=mood&theme=dark&lang=zh&state=device&preset=${preset}`);
    await assertPageFits(page);
    await expect(page.locator(".echo-journal__report-range")).toHaveText(expected.range);
    await expect(page.locator(".echo-journal__timeline-card svg")).toHaveAttribute("data-timeline-points", String(expected.count));
    await expect(page.locator(".echo-journal__timeline-card ol.echo-journal__sr-only li")).toHaveCount(expected.count);
    await assertTimelineDensity(page);
    const tickCount = await page.locator(".echo-journal__timeline-date-labels span").count();
    expect(tickCount).toBeLessThanOrEqual(preset === "year" ? 12 : 7);
    expect(tickCount).toBeGreaterThan(0);
    await expect(page.locator(".echo-journal__timeline-legend")).toHaveCount(0);
    await expect(page.locator(".echo-journal__timeline-header p")).toHaveCount(0);
    await expect(page.locator(".echo-journal__timeline-context span")).toHaveCount(0);
    if (preset === "single") {
      const point = await page.locator(".echo-journal__timeline-point.is-persistent-missing").boundingBox();
      const plot = await page.locator(".echo-journal__timeline-plot-inner").boundingBox();
      if (!point || !plot) throw new Error("single-day timeline not visible");
      expect(Math.abs((point.x + point.width / 2) - (plot.x + plot.width / 2))).toBeLessThan(2);
    }
    await page.screenshot({ path: path.join(output, `mood-${preset}-dark-zh-390-100-rc6-simulator.png`), fullPage: true });
  });
}

for (const width of [1440, 390, 360]) {
  test(`year W1 uses uncluttered month ticks at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
    await page.goto(`${harness}?page=mood&theme=dark&lang=${width === 1440 ? "en" : "zh"}&state=device&preset=year`);
    await assertPageFits(page);
    const svg = page.locator(".echo-journal__timeline-card svg");
    await expect(svg).toHaveAttribute("data-timeline-density", "dense");
    await expect(svg).toHaveAttribute("data-tick-mode", "month");
    await expect(page.locator(".echo-journal__timeline-point.is-persistent-missing")).toHaveCount(0);
    const labels = page.locator(".echo-journal__timeline-date-labels span");
    await expect(labels).toHaveCount(9);
    const overlap = await labels.evaluateAll((nodes) => nodes.some((node, index) => nodes.slice(index + 1).some((other) => {
      const first = node.getBoundingClientRect();
      const second = other.getBoundingClientRect();
      return first.left < second.right && first.right > second.left && first.top < second.bottom && first.bottom > second.top;
    })));
    expect(overlap).toBe(false);
    await page.screenshot({ path: path.join(output, `mood-year-dense-dark-${width === 1440 ? "en" : "zh"}-${width}-100-rc6-simulator.png`), fullPage: true });
  });
}

test("cross-year custom W1 labels identify both years", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${harness}?page=mood&theme=light&lang=zh&state=device&preset=custom`);
  const svg = page.locator(".echo-journal__timeline-card svg");
  await expect(svg).toHaveAttribute("data-tick-mode", "year-month");
  await expect(page.locator(".echo-journal__timeline-date-labels")).toContainText("2025.12");
  await expect(page.locator(".echo-journal__timeline-date-labels")).toContainText("2026.01");
  await expect(page.locator(".echo-journal__timeline-date-line.is-major")).toHaveCount(2);
});

test("ResizeObserver changes the same 30-day W1 between roomy and dense", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${harness}?page=mood&theme=light&lang=zh&state=device&preset=last30`);
  const svg = page.locator(".echo-journal__timeline-card svg");
  await expect(svg).toHaveAttribute("data-timeline-density", "roomy");
  expect(await page.locator(".echo-journal__timeline-point.is-persistent-missing").count()).toBeGreaterThan(0);
  const before = Number(await svg.getAttribute("data-observer-updates"));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(svg).toHaveAttribute("data-timeline-density", "dense");
  await expect(page.locator(".echo-journal__timeline-point.is-persistent-missing")).toHaveCount(0);
  expect(Number(await svg.getAttribute("data-observer-updates"))).toBeGreaterThan(before);
});

const adaptiveRadarCases = [
  { state: "max16", compare: false, expectedMax: "25", current: "16.7,16.7,16.7,16.7,16.7,16.7,0,0", file: "radar-max-16-7-scale-25" },
  { state: "max33", compare: false, expectedMax: "50", current: "33.3,16.7,16.7,16.7,16.7,0,0,0", file: "radar-max-33-3-scale-50" },
  { state: "max50", compare: false, expectedMax: "50", current: "0,16.7,33.3,0,0,50,0,0", file: "radar-max-50-scale-50" },
  { state: "max67", compare: false, expectedMax: "75", current: "66.7,33.3,0,0,0,0,0,0", file: "radar-max-66-7-scale-75-sparse" },
  { state: "max100", compare: false, expectedMax: "100", current: "100,0,0,0,0,0,0,0", file: "radar-max-100-scale-100-sparse" },
  { state: "compare67", compare: true, expectedMax: "75", current: "0,16.7,33.3,0,0,50,0,0", previous: "66.7,33.3,0,0,0,0,0,0", file: "radar-current-50-previous-66-7-shared-scale-75" },
];

for (const scenario of adaptiveRadarCases) {
  test(`adaptive radar ${scenario.file}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${harness}?page=mood&theme=dark&lang=zh&state=${scenario.state}&compare=${scenario.compare ? "1" : "0"}`);
    await assertPageFits(page);
    const svg = page.locator(".echo-journal__radar-chart svg");
    await expect(svg).toHaveAttribute("data-radar-display-max", scenario.expectedMax);
    await expect(svg).toHaveAttribute("data-current-values", scenario.current);
    await expect(svg).toHaveAttribute("data-previous-values", scenario.previous ?? "");
    await expect(page.locator(".echo-journal__radar-scale")).toHaveText(`上限 ${scenario.expectedMax}%`);
    await expect(svg.locator("desc")).toContainText(`显示上限为 ${scenario.expectedMax}%`);
    await expect(page.locator(".echo-journal__radar-grid")).toHaveCount(4);
    if (scenario.state === "compare67") {
      await expect(page.locator(".echo-journal__radar-table tbody tr").first()).toContainText("-66.7%");
      await expect(page.locator(".echo-journal__radar-table tbody tr").nth(2)).toContainText("+33.3%");
    }
    if (scenario.state === "max67" || scenario.state === "max100") {
      await expect(page.locator(".echo-journal__radar-period.is-current")).toHaveCount(0);
      expect(await page.locator(".echo-journal__radar-point.is-current").count()).toBeGreaterThan(0);
    }
    await assertRadarScaleClear(page);
    await page.screenshot({ path: path.join(output, `${scenario.file}-dark-zh-390-100-rc6-simulator.png`), fullPage: true });
  });
}

test("W1 plot is centered and all mood-label centers align to grid lines", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${harness}?page=mood&theme=light&lang=en&state=device&preset=month`);
  const metrics = await page.locator(".echo-journal__timeline-stage").evaluate((stage) => {
    const plot = stage.querySelector(".echo-journal__timeline-plot").getBoundingClientRect();
    const host = stage.getBoundingClientRect();
    const labels = [...stage.querySelectorAll(".echo-journal__timeline-y-labels span")];
    return {
      centerDelta: Math.abs((plot.left + plot.width / 2) - (host.left + host.width / 2)),
      labelDeltas: labels.map((node, index) => {
        const rect = node.getBoundingClientRect();
        const expected = plot.top + index / 7 * plot.height;
        return Math.abs(rect.top + rect.height / 2 - expected);
      }),
      labelStyles: labels.map((node) => {
        const style = getComputedStyle(node);
        return [style.color, style.fontSize, style.fontWeight, style.lineHeight, style.opacity];
      }),
    };
  });
  expect(metrics.centerDelta).toBeLessThan(1);
  expect(Math.max(...metrics.labelDeltas)).toBeLessThan(1);
  expect(new Set(metrics.labelStyles.map((style) => style.join("|"))).size).toBe(1);
});

test("comparison leaves the top range current-only and dates the radar periods", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto(`${harness}?page=mood&theme=light&lang=zh&state=device&preset=last7&compare=1`);
  await expect(page.locator(".echo-journal__report-range")).toHaveText("2026-09-17 — 2026-09-23");
  await expect(page.locator(".echo-journal__report-range")).not.toContainText("上一期");
  await expect(page.locator(".echo-journal__radar-heading p")).toContainText("当前日期 2026.09.17 - 2026.09.23 · 对比日期 2026.09.10 - 2026.09.16");
  await expect(page.locator(".echo-journal__radar-heading p")).not.toContainText("0–100");
});

test("long English mood labels stay aligned without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto(`${harness}?page=mood&theme=dark&lang=en&state=long&preset=year`);
  await assertPageFits(page);
  const deltas = await page.locator(".echo-journal__timeline-stage").evaluate((stage) => {
    const plot = stage.querySelector(".echo-journal__timeline-plot").getBoundingClientRect();
    return [...stage.querySelectorAll(".echo-journal__timeline-y-labels span")].map((node, index) => {
      const rect = node.getBoundingClientRect();
      return Math.abs(rect.top + rect.height / 2 - (plot.top + index / 7 * plot.height));
    });
  });
  expect(Math.max(...deltas)).toBeLessThan(1);
});

test("W1 keyboard and touch hit layer move the nearest date without navigation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${harness}?page=mood&theme=dark&lang=zh&state=device`);
  const chart = page.locator(".echo-journal__timeline-card svg");
  const plot = page.locator(".echo-journal__timeline-plot-inner");
  const box = await plot.boundingBox();
  if (!box) throw new Error("timeline plot not visible");
  for (const [fraction, expected] of [[0, "0"], [0.5, /^(14|15)$/], [1, "29"]]) {
    await plot.evaluate((node, xFraction) => node.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, pointerType: "mouse", clientX: node.getBoundingClientRect().left + node.clientWidth * Number(xFraction),
    })), fraction);
    await expect(chart).toHaveAttribute("data-active-index", expected);
  }
  for (const [fraction, expected] of [[0, "0"], [0.5, /^(14|15)$/], [1, "29"]]) {
    await plot.evaluate((node, xFraction) => node.dispatchEvent(new PointerEvent("click", {
      bubbles: true, pointerType: "touch", clientX: node.getBoundingClientRect().left + node.clientWidth * Number(xFraction),
    })), fraction);
    await expect(chart).toHaveAttribute("data-active-index", expected);
  }
  await chart.focus();
  await expect(chart).toHaveAttribute("data-active-index", "29");
  await chart.press("ArrowLeft");
  await expect(chart).toHaveAttribute("data-active-index", "28");
  await expect(page.locator(".echo-journal__timeline-tooltip")).toContainText("无聊");
  await expect(page.locator('.echo-journal__timeline-point.is-recorded[data-index="28"]')).toHaveClass(/is-active/);
  await chart.press("Home");
  await expect(chart).toHaveAttribute("data-active-index", "0");
  await expect(page.locator(".echo-journal__timeline-tooltip")).toContainText("未记录");
  await expect(page.locator(".echo-journal__timeline-point.is-focus-proxy")).toBeVisible();
  await plot.evaluate((node, width) => node.dispatchEvent(new PointerEvent("click", {
    bubbles: true, pointerType: "touch", clientX: node.getBoundingClientRect().left + width * 13 / 29,
  })), box.width);
  await expect(chart).toHaveAttribute("data-active-index", "13");
  await expect(page.locator(".echo-journal__timeline-tooltip")).toContainText("未记录");
  await expect(page.locator(".echo-journal__timeline-tooltip")).toBeVisible();
  await expect(page).toHaveURL(/report-0\.5-simulator\.html/);
  await chart.evaluate((node) => node.blur());
  await expect(page.locator(".echo-journal__timeline-point.is-focus-proxy")).toBeHidden();
});
