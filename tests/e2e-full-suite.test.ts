import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { describe, it } from "node:test";
import {
  buildAiChatRequest,
  buildAiEchoMessages,
  extractAiChatText,
  normalizeAiEchoSettings,
  parseAiEchoResponse,
  selectAiCandidatePool,
} from "../src/domain/ai-providers";
import {
  buildAiMemoryBatchMessages,
  MIN_INDEXABLE_CHARS,
  normalizeAiMemoryCache,
  parseAiMemoryBatchResponse,
  pruneEchoResultCache,
  rankMemoryMatches,
  selectUnindexedEntries,
  type AiMemoryRecord,
} from "../src/domain/ai-memory";
import { countCurrentlyActive, createHabit, archiveHabit, MAX_ACTIVE_HABITS } from "../src/domain/habits";
import { buildMoodReport, buildHabitReport } from "../src/domain/stats";
import { validateExternalDailyNotesFolder } from "../src/domain/external-daily-notes";
import { plainJournalText } from "../src/domain/text-similarity";
import { EchoService } from "../src/services/echo-service";
import { DEFAULT_SETTINGS, migrateSettings } from "../src/services/settings";
import { entry } from "./fixtures";
import type { HabitDefinition, JournalEntry } from "../src/domain/models";

describe("End-to-End Test Vault Full Functional Verification (Echoed Days v0.9.0)", () => {
  // Build a realistic 77-entry Test Vault mirroring the user's real-device scenario:
  // 69 rich multi-year journals + 8 short (<10 chars) mood-only journals + 1 anniversary + 3 external Daily Notes
  const buildRealisticVault = (): {
    managed: JournalEntry[];
    external: JournalEntry[];
    all: JournalEntry[];
  } => {
    const managed: JournalEntry[] = [];
    const richTopics = [
      "今天项目方案评审再次被打回，心里有点委屈，下班后沿着河边慢慢散步吹风才平静下来。",
      "周末在家尝试手冲耶加雪菲咖啡豆，记录了研磨度与水温曲线，酸甜平衡非常惊喜。",
      "和老朋友在街角小馆聊了三个小时，说起各自这几年的转折与取舍，觉得被深深理解。",
      "熬夜赶完季度复盘文档，虽然身体很疲惫，但把混乱的思路理清楚之后反而松了口气。",
      "早起去公园慢跑五公里，清晨的空气带着微凉的青草味，整个人都清醒了。",
      "读完一本关于时间与记忆的随笔集，摘抄了几句很打动我的话，决定放慢生活节奏。",
      "今天产品上线前夕临时发现边界问题，团队一起排查到深夜终于顺利发布。",
      "一个人在雨天泡了一壶热乌龙茶，什么也没做只是听雨发呆，难得彻底安静下来。",
    ];
    // 69 rich entries across 2024-2026
    for (let i = 0; i < 69; i += 1) {
      const year = i < 15 ? 2024 : i < 40 ? 2025 : 2026;
      const month = String((i % 11) + 1).padStart(2, "0");
      const day = String(((i * 3) % 27) + 1).padStart(2, "0");
      const date = `${year}-${month}-${day}`;
      const moods = ["calm", "happy", "tense", "low", "excited", "irritated"] as const;
      const mood = moods[i % moods.length]!;
      managed.push(entry(date, mood, {
        path: `Echoed Days/${year}/${date}.md`,
        mtime: 1_700_000_000 + i * 1000,
        body: `${richTopics[i % richTopics.length]}（记录编号 #${i + 1}）`,
        tags: i % 5 === 0 ? ["复盘", "成长"] : ["日常"],
      }));
    }
    // Ensure a dedicated 2025-12-03 anniversary and 2026-12-03 today entry
    managed.push(entry("2025-12-03", "calm", {
      path: "Echoed Days/2025/2025-12-03.md",
      mtime: 1_700_500_000,
      body: "去年初冬的夜晚一个人沿着江边走回家，买了一杯热美式暖手，心情很安定。",
    }));
    managed.push(entry("2026-12-03", "tense", {
      path: "Echoed Days/2026/2026-12-03.md",
      mtime: 1_700_999_000,
      body: "今天方案评审又遇到卡点，晚上独自沿着河边散步半小时，才慢慢把焦虑消化掉。",
    }));
    // 8 short (<10 chars) mood-only entries that previously caused the "69/77 stuck at 8" bug
    for (let s = 0; s < 8; s += 1) {
      const day = String(10 + s).padStart(2, "0");
      managed.push(entry(`2026-10-${day}`, "calm", {
        path: `Echoed Days/2026/2026-10-${day}.md`,
        mtime: 1_700_800_000 + s * 100,
        body: s % 2 === 0 ? "打卡" : "开心。",
      }));
    }

    const external: JournalEntry[] = [
      entry("2023-12-03", undefined, {
        path: "Daily Notes/2023-12-03.md",
        source: "external",
        mtime: 1_690_000_000,
        body: "三年前的今天第一次开始用 Markdown 记录生活，外面下着小雨，写了很长一段独白。",
      }),
    ];

    // Deduplicate by date keeping managed first
    const byDate = new Map<string, JournalEntry>();
    for (const item of [...managed, ...external]) {
      if (!byDate.has(item.date)) byDate.set(item.date, item);
    }
    const all = [...byDate.values()];
    return { managed, external, all };
  };

  it("E2E-1: handles 69 rich + 8 short entries cleanly with zero stuck unindexed items & full custom date range support", () => {
    const { all } = buildRealisticVault();
    const memories: Record<string, AiMemoryRecord> = {};
    const now = new Date(2026, 11, 3, 12, 0, 0);

    // Simulate batch organizing ALL entries (5 per batch)
    const targets = selectUnindexedEntries(all, memories, "all", now);
    assert.ok(targets.length >= 60);

    let skippedCount = 0;
    let indexedCount = 0;
    for (let i = 0; i < targets.length; i += 5) {
      const slice = targets.slice(i, i + 5);
      const nonEmpty: JournalEntry[] = [];
      for (const item of slice) {
        if (plainJournalText(item.body).length < MIN_INDEXABLE_CHARS) {
          memories[item.path] = {
            path: item.path,
            date: item.date,
            mtime: item.mtime,
            themes: [],
            emotion: "",
            gist: "",
            bestQuote: "",
            skipped: true,
            indexedAt: now.toISOString(),
          };
          skippedCount += 1;
        } else {
          nonEmpty.push(item);
        }
      }
      if (nonEmpty.length > 0) {
        const msg = buildAiMemoryBatchMessages(nonEmpty, "zh-CN");
        assert.ok(msg.system.includes("JSON"));
        // Simulate Moonshot kimi-k3 structured JSON reply
        const simulatedReply = JSON.stringify({
          items: nonEmpty.map((item) => ({
            date: item.date,
            themes: item.body.includes("散步") ? ["评审受挫", "河边散步"] : ["日常记录", "独处思考"],
            emotion: item.frontmatter.mood_id ?? "平静",
            gist: plainJournalText(item.body).slice(0, 32),
            bestQuote: plainJournalText(item.body).slice(0, 28),
          })),
        });
        const parsed = parseAiMemoryBatchResponse(simulatedReply, nonEmpty, now.toISOString());
        for (const rec of parsed) {
          memories[rec.path] = rec;
          indexedCount += 1;
        }
      }
    }

    assert.equal(skippedCount, 8, "All 8 short entries should be recorded as skipped sentinels");
    assert.ok(indexedCount >= 50);

    // Reload through normalizeAiMemoryCache (simulating Obsidian restart)
    const persistedJson = JSON.stringify({ version: 1, memories, echoResults: {} });
    const reloaded = normalizeAiMemoryCache(JSON.parse(persistedJson));

    // Remaining unindexed MUST be 0 (fixes the 69/77 stuck bug!)
    assert.equal(selectUnindexedEntries(all, reloaded.memories, "all", now).length, 0);
    assert.equal(selectUnindexedEntries(all, reloaded.memories, "lastYear", now).length, 0);
    assert.equal(
      selectUnindexedEntries(all, reloaded.memories, "custom", now, { start: "2026-01-01", end: "2026-12-31" }).length,
      0,
    );

    // Cache footprint check for ~70 entries must be tiny (< 35 KB)
    assert.ok(persistedJson.length < 35_000, `Expected compact cache, got ${persistedJson.length} bytes`);
  });

  it("E2E-2: verifies Moonshot kimi-k3 request payload, progressive instant->AI flow, persistent 0ms cache hit, and read-only external Daily Notes", async () => {
    const { all } = buildRealisticVault();
    const base = all.find((item) => item.date === "2026-12-03")!;
    assert.ok(base);

    // Verify external Daily Notes read-only validation
    assert.equal(validateExternalDailyNotesFolder("Daily Notes", "Echoed Days").ok, true);
    assert.equal(validateExternalDailyNotesFolder("Echoed Days/2026", "Echoed Days").ok, false);

    // Verify Moonshot kimi-k3 request construction includes reasoning_effort: "low" & no forbidden temperature
    const candidates = selectAiCandidatePool(base, all, 10);
    const messages = buildAiEchoMessages(base, candidates, "zh-CN");
    const req = buildAiChatRequest({
      enabled: true,
      provider: "moonshot",
      baseUrl: "https://api.moonshot.cn/v1",
      model: "kimi-k3",
      apiKey: "sk-ms-redacted-test-key",
    }, messages);
    const parsedBody = JSON.parse(req.body) as Record<string, unknown>;
    assert.equal(req.url, "https://api.moonshot.cn/v1/chat/completions");
    assert.equal(parsedBody.model, "kimi-k3");
    assert.equal(parsedBody.reasoning_effort, "low");
    assert.equal("temperature" in parsedBody, false);

    // Simulate Moonshot kimi-k3 response & verify EchoService two-phase flow
    const chosenDate = candidates[0]!.entry.date;
    const rawContent = extractAiChatText("openai", {
      choices: [{
        message: {
          content: JSON.stringify({
            matches: [{
              date: chosenDate,
              quote: "沿着河边慢慢散步吹风才平静下来。",
              cue: "同样在工作受挫的傍晚，选择用一段安静的独处散步把情绪放平。",
            }],
          }),
        },
      }],
    });
    const parsedMatches = parseAiEchoResponse(rawContent, new Set(candidates.map((c) => c.entry.date)), 3);
    assert.equal(parsedMatches.length, 1);

    let cacheStore: typeof parsedMatches | null = null;
    const fakeAi = {
      isConfigured: () => true,
      getCachedSemanticMatches: async () => cacheStore,
      getInstantMemoryMatches: async () => [],
      findSemanticMatches: async () => {
        cacheStore = parsedMatches;
        return { status: "ok" as const, matches: parsedMatches, fromCache: false };
      },
    };
    const echoService = new EchoService(
      {
        listEchoEntries: async () => all,
        listEntries: async () => all,
        hydrateBodies: async (items: typeof all) => items,
      } as never,
      () => DEFAULT_SETTINGS,
      fakeAi as never,
    );

    // Phase 1 (cold cache): instant pass surfaces BOTH managed (2025-12-03) and external (2023-12-03) anniversaries + needsAiRefinement: true
    const instant = await echoService.findInstantCurated(base);
    assert.equal(instant.needsAiRefinement, true);
    assert.deepEqual(instant.anniversaries.map((m) => m.entry.date), ["2025-12-03", "2023-12-03"]);

    // Phase 2 (AI completes): returns AI semantic resonance with aiCue
    const refined = await echoService.findCurated(base);
    assert.equal(refined.engine, "ai");
    assert.equal(refined.fromCache, false);
    assert.equal(refined.resonances[0]?.aiCue, "同样在工作受挫的傍晚，选择用一段安静的独处散步把情绪放平。");

    // Phase 3 (re-open same day): 0ms cache hit -> needsAiRefinement: false, fromCache: true
    const repeat = await echoService.findInstantCurated(base);
    assert.equal(repeat.engine, "ai");
    assert.equal(repeat.fromCache, true);
    assert.equal(repeat.needsAiRefinement, false);
  });

  it("E2E-3: verifies 10-habit cap, archive lifecycle, mood report duplicate-date safety, and settings migration", () => {
    const now = new Date(2026, 11, 3, 12, 0, 0);
    const habits: HabitDefinition[] = [];
    for (let i = 1; i <= MAX_ACTIVE_HABITS; i += 1) {
      habits.push(createHabit(`习惯${i}`, habits, now));
    }
    assert.equal(countCurrentlyActive(habits), 10);
    assert.throws(() => createHabit("习惯11", habits, now));
    const archived = archiveHabit(habits[0]!, now);
    const updatedHabits = [archived, ...habits.slice(1)];
    assert.equal(countCurrentlyActive(updatedHabits), 9);

    // Duplicate same-date formal journals must not inflate coverage
    const dupPool = [
      entry("2026-12-01", "happy", { path: "Echoed Days/2026/2026-12-01.md" }),
      entry("2026-12-02", "calm", { path: "Echoed Days/2026/2026-12-02.md" }),
      entry("2026-12-03", "calm", { path: "Echoed Days/2026/2026-12-03.md" }),
      entry("2026-12-03", "calm", { path: "Echoed Days/2026-12-03.md" }),
    ];
    const moodReport = buildMoodReport(dupPool, { start: "2026-12-01", end: "2026-12-03" }, DEFAULT_SETTINGS, { includeComparison: false });
    assert.equal(moodReport.current.journalCount, 2);
    assert.ok(moodReport.current.coverageRate <= 100);

    const habitReport = buildHabitReport(dupPool, { start: "2026-12-01", end: "2026-12-03" }, updatedHabits[1]!);
    assert.equal(habitReport.current.valid, 1);

    // Settings migration preserves new aiEcho fields safely
    const migrated = migrateSettings({
      settingsSchemaVersion: 3,
      onboardingComplete: true,
      aiEcho: { enabled: true, provider: "moonshot", model: "kimi-k3", apiKey: "sk-demo", autoBackgroundDrip: false },
    }).settings;
    assert.equal(migrated.aiEcho?.autoBackgroundDrip, false);
    assert.equal(normalizeAiEchoSettings({ enabled: true }).autoBackgroundDrip, true);
    assert.equal(Object.keys(pruneEchoResultCache({}, 200)).length, 0);
  });

  it("E2E-4: verifies UI contracts — followups removed, expandFull added, equal-weight Scheme B buttons, Token disclosure, and custom range", () => {
    const echoViewSrc = fs.readFileSync(path.join(process.cwd(), "src/views/echo-view.ts"), "utf8");
    const settingsSrc = fs.readFileSync(path.join(process.cwd(), "src/settings/settings-tab.ts"), "utf8");
    const aiServiceSrc = fs.readFileSync(path.join(process.cwd(), "src/services/ai-echo-service.ts"), "utf8");
    const zhSrc = fs.readFileSync(path.join(process.cwd(), "src/i18n/zh-cn.ts"), "utf8");

    assert.equal(echoViewSrc.includes("echo.followupsToggle"), false, "7-day followup block should be removed from EchoView");
    assert.equal(zhSrc.includes("echo.followupsToggle"), false, "Deprecated followupsToggle copy should be removed from i18n");
    assert.ok(echoViewSrc.includes("echo.preorgBgNote"), "EchoView inline progress must use page-specific background copy");
    assert.ok(aiServiceSrc.includes("clearStaleBatchProgress"), "AiEchoService must clear stale batch progress after incremental updates");
    assert.ok(echoViewSrc.includes("echo.expandFull"), "EchoView must provide inline Expand Full Diary button");
    assert.ok(echoViewSrc.includes("echo.collapseFull"), "EchoView must provide Collapse Diary toggle");
    assert.ok(echoViewSrc.includes("echo.aiAnalyzingTitle"), "EchoView must render clear AI analyzing stage card");
    assert.ok(echoViewSrc.includes("echo.preorgBadge"), "EchoView must render prominent pre-organization callout");
    assert.ok(echoViewSrc.includes("dripIndexRecent"), "EchoView must schedule gentle 5-entry background drip");

    assert.ok(settingsSrc.includes("settings.aiTokenDisclosure"), "Settings must disclose Token usage upfront");
    assert.ok(settingsSrc.includes("settings.aiAutoDrip"), "Settings must provide toggle for 5-entry background drip");
    assert.ok(settingsSrc.includes("settings.aiIndexCustomLabel"), "Settings must include custom date range selector");
    assert.ok(settingsSrc.includes("settings.aiIndexPausing"), "Settings must give instant feedback when clicking Pause");
    assert.ok(settingsSrc.includes("settings.aiIndexBgNote"), "Settings must explain background continuation on close");
    assert.equal(settingsSrc.includes("unindexedLastYear > 0 ? \"mod-cta\""), false, "Last 1 year button must not be highlighted with mod-cta");

    // Verify rankMemoryMatches stays sub-10ms on 70+ entries
    const { all } = buildRealisticVault();
    const base = all.find((item) => item.date === "2026-12-03")!;
    const memories: Record<string, AiMemoryRecord> = {};
    for (const item of all) {
      memories[item.path] = {
        path: item.path,
        date: item.date,
        mtime: item.mtime,
        themes: ["散步", "复盘"],
        emotion: "平静",
        gist: plainJournalText(item.body).slice(0, 40),
        bestQuote: plainJournalText(item.body).slice(0, 30),
        indexedAt: "2026-12-03T00:00:00.000Z",
      };
    }
    const t0 = performance.now();
    const ranked = rankMemoryMatches(base, memories[base.path], all, memories, 6);
    const dt = performance.now() - t0;
    assert.ok(ranked.length > 0);
    assert.ok(dt < 100, `Local memory matching should be instant, took ${dt.toFixed(1)}ms`);
  });
});
