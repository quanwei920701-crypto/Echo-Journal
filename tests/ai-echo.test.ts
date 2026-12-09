import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AI_PROVIDER_PRESETS,
  buildAiChatRequest,
  buildAiEchoMessages,
  defaultAiEchoSettings,
  extractAiChatText,
  getAiProviderPreset,
  isAiEchoConfigured,
  isAiFeatureEnabled,
  normalizeAiEchoSettings,
  parseAiEchoResponse,
  selectAiCandidatePool,
} from "../src/domain/ai-providers";
import {
  buildAiMemoryBatchMessages,
  estimateRemainingSeconds,
  isReasoningModelName,
  normalizeAiMemoryCache,
  parseAiMemoryBatchResponse,
  pruneEchoResultCache,
  rankMemoryMatches,
  selectUnindexedEntries,
  type AiMemoryRecord,
  type CachedAiEchoResult,
} from "../src/domain/ai-memory";
import { findFollowupEntries, selectNonAdjacentEchoes } from "../src/domain/echo";
import { rankSimilarDocuments, tokenizeDocument } from "../src/domain/text-similarity";
import { EchoService } from "../src/services/echo-service";
import { DEFAULT_SETTINGS, migrateSettings } from "../src/services/settings";
import { entry } from "./fixtures";

describe("AI provider presets and multi-protocol adapters (v0.9.0)", () => {
  it("includes Moonshot (Kimi), DeepSeek, OpenAI, Qwen, Zhipu, Claude, Gemini, Ollama, and Custom presets", () => {
    const ids = AI_PROVIDER_PRESETS.map((preset) => preset.id);
    for (const expected of ["moonshot", "deepseek", "openai", "qwen", "zhipu", "claude", "gemini", "ollama", "custom"]) {
      assert.ok(ids.includes(expected as never), `Missing preset: ${expected}`);
    }
    const kimi = getAiProviderPreset("moonshot");
    assert.equal(kimi.defaultBaseUrl, "https://api.moonshot.cn/v1");
    assert.equal(kimi.defaultModel, "kimi-k3");
    assert.equal(kimi.protocol, "openai");
    assert.equal(getAiProviderPreset("ollama").requiresApiKey, false);
  });

  it("builds valid requests and parses responses for OpenAI/Kimi, Anthropic Claude, and Google Gemini protocols", () => {
    const messages = { system: "Return JSON", user: "Find echoes" };

    // Moonshot (Kimi) - OpenAI compatible (no hardcoded temperature so kimi-k3 / reasoning models succeed)
    const kimiReq = buildAiChatRequest({
      enabled: true,
      provider: "moonshot",
      baseUrl: "https://api.moonshot.cn/v1/",
      model: "kimi-k3",
      apiKey: "sk-kimi-test",
    }, messages);
    assert.equal(kimiReq.url, "https://api.moonshot.cn/v1/chat/completions");
    assert.equal(kimiReq.headers.Authorization, "Bearer sk-kimi-test");
    assert.equal("temperature" in (JSON.parse(kimiReq.body) as Record<string, unknown>), false);
    assert.equal(
      extractAiChatText("openai", { choices: [{ message: { content: "{\"matches\":[]}" } }] }),
      "{\"matches\":[]}",
    );

    // Local Ollama - no Authorization header when apiKey is blank
    const ollamaReq = buildAiChatRequest({
      enabled: true,
      provider: "ollama",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5:7b",
      apiKey: "",
    }, messages);
    assert.equal(ollamaReq.url, "http://localhost:11434/v1/chat/completions");
    assert.equal("Authorization" in ollamaReq.headers, false);

    // Anthropic Claude
    const claudeReq = buildAiChatRequest({
      enabled: true,
      provider: "claude",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-3-5-haiku-latest",
      apiKey: "sk-ant-test",
    }, messages);
    assert.equal(claudeReq.url, "https://api.anthropic.com/v1/messages");
    assert.equal(claudeReq.headers["x-api-key"], "sk-ant-test");
    assert.equal(claudeReq.headers["anthropic-version"], "2023-06-01");
    assert.equal(
      extractAiChatText("anthropic", { content: [{ type: "text", text: "{\"matches\":[]}" }] }),
      "{\"matches\":[]}",
    );

    // Google Gemini
    const geminiReq = buildAiChatRequest({
      enabled: true,
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      apiKey: "AIza-test",
    }, messages);
    assert.equal(
      geminiReq.url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    );
    assert.equal(geminiReq.headers["x-goog-api-key"], "AIza-test");
    assert.equal(
      extractAiChatText("gemini", { candidates: [{ content: { parts: [{ text: "{\"matches\":[]}" }] } }] }),
      "{\"matches\":[]}",
    );
  });

  it("parses fenced JSON responses strictly and rejects hallucinated dates", () => {
    const allowed = new Set(["2026-04-29", "2025-09-14"]);
    const raw = [
      "```json",
      JSON.stringify({
        matches: [
          { date: "2026-04-29", quote: "沿着河边慢慢走回去。", cue: "相似的受挫后独处时刻。" },
          { date: "1999-01-01", quote: "幻觉日期", cue: "应该被过滤掉" },
          { date: "2026-04-29", quote: "重复日期", cue: "应该去重" },
          { date: "2025-09-14", quote: "泡了壶热茶写下来。", cue: "同样给自己留出独处空隙。" },
        ],
      }),
      "```",
    ].join("\n");
    const parsed = parseAiEchoResponse(raw, allowed);
    assert.deepEqual(parsed.map((item) => item.date), ["2026-04-29", "2025-09-14"]);
    assert.equal(parsed[0]?.cue, "相似的受挫后独处时刻。");
    assert.deepEqual(parseAiEchoResponse("not json at all", allowed), []);
  });

  it("selects a bounded diverse candidate pool and builds bilingual prompt messages", () => {
    const base = entry("2026-12-03", "tense", {
      body: "今天方案评审再次被打回，晚上一个人沿着公园散步才慢慢平静下来。",
    });
    const pool = [
      base,
      entry("2026-12-03", "calm", { path: "Dup/2026-12-03.md", body: "同日应该排除" }),
      entry("2026-11-01", "calm", { body: "太短" }),
      ...Array.from({ length: 30 }, (_, index) => {
        const day = String((index % 28) + 1).padStart(2, "0");
        const month = index < 28 ? "05" : "06";
        return entry(`2026-${month}-${day}`, "calm", {
          body: `这是第 ${index + 1} 篇真实历史日记正文，记录了工作节奏、心情变化与晚间思考的详细片段。`,
        });
      }),
    ];
    const candidates = selectAiCandidatePool(base, pool, 12);
    assert.equal(candidates.length, 12);
    assert.equal(candidates.some((item) => item.entry.date === "2026-12-03"), false);
    const zhMsg = buildAiEchoMessages(base, candidates.slice(0, 2), "zh-CN");
    const enMsg = buildAiEchoMessages(base, candidates.slice(0, 2), "en");
    assert.ok(zhMsg.system.includes("JSON"));
    assert.ok(enMsg.system.includes("JSON"));
  });

  it("normalizes aiEcho settings with offline default and validates configuration readiness", () => {
    const defaults = migrateSettings({}).settings;
    assert.equal(defaults.aiEcho?.enabled, false);
    assert.equal(defaults.aiEcho?.provider, "moonshot");
    assert.equal(isAiEchoConfigured(defaults.aiEcho), false);

    const kimiReady = normalizeAiEchoSettings({
      enabled: true,
      provider: "moonshot",
      apiKey: "sk-kimi-123",
    });
    assert.equal(isAiEchoConfigured(kimiReady), true);

    const ollamaReady = normalizeAiEchoSettings({
      enabled: true,
      provider: "ollama",
      apiKey: "",
    });
    assert.equal(isAiEchoConfigured(ollamaReady), true);
    assert.equal(isAiEchoConfigured(defaultAiEchoSettings()), false);
  });
});

describe("Curated echoes, 7-day follow-ups, and tightened offline precision (v0.9.0)", () => {
  it("finds chronological follow-up entries strictly within the next 7 days", () => {
    const pool = [
      entry("2026-04-28", "calm", { body: "前一天" }),
      entry("2026-04-29", "tense", { body: "当天" }),
      entry("2026-05-05", "happy", { body: "6天后" }),
      entry("2026-05-02", "calm", { body: "3天后" }),
      entry("2026-05-07", "happy", { body: "8天后，超窗" }),
    ];
    const followups = findFollowupEntries("2026-04-29", pool, { windowDays: 7, maxCount: 3 });
    assert.deepEqual(followups.map((item) => item.date), ["2026-05-02", "2026-05-05"]);
  });

  it("suppresses personal high-frequency daily filler words on larger vaults in offline BM25", () => {
    const docs = Array.from({ length: 24 }, (_, index) => ({
      id: `doc-${index}`,
      doc: tokenizeDocument(
        index === 0
          ? "今天开会午饭加班之后，决定学习手冲咖啡豆烘焙曲线和酸度平衡。"
          : index === 7
            ? "今天开会午饭加班，周末去学了手冲咖啡豆烘焙曲线，记录了酸度平衡。"
            : `今天开会午饭加班整理日常琐事第${index}天，按时下班回家休息。`,
      ),
    }));
    const matches = rankSimilarDocuments("doc-0", docs[0]!.doc, docs);
    assert.deepEqual(matches.map((match) => match.id), ["doc-7"]);
  });

  it("returns unified anniversaries + AI semantic resonances with 7-day follow-ups in EchoService.findCurated", async () => {
    const base = entry("2026-12-03", "tense", {
      body: "今天方案评审又被打回，晚上独自散步平复心情。",
    });
    const anniversary = entry("2025-12-03", "calm", {
      body: "去年初冬的夜晚买了一杯热美式慢慢走回家。",
    });
    const resonant = entry("2026-04-29", "tense", {
      body: "评审会结束后心情低落，沿着河边走了很久。",
    });
    const followup = entry("2026-05-02", "happy", {
      body: "重新拆分了版本，今天推进顺利多了。",
    });
    const pool = [base, anniversary, resonant, followup];

    const fakeAi = {
      isConfigured: () => true,
      findSemanticMatches: async () => ({
        status: "ok" as const,
        matches: [{
          date: "2026-04-29",
          quote: "沿着河边走了很久。",
          cue: "相似的评审受挫后独处平复的时刻。",
        }],
      }),
    };

    const service = new EchoService(
      {
        listEchoEntries: async () => pool,
        listEntries: async () => pool,
        hydrateBodies: async (items: typeof pool) => items,
      } as never,
      () => DEFAULT_SETTINGS,
      fakeAi as never,
    );

    const curated = await service.findCurated(base);
    assert.equal(curated.engine, "ai");
    assert.deepEqual(curated.anniversaries.map((item) => item.entry.date), ["2025-12-03"]);
    assert.deepEqual(curated.resonances.map((item) => item.entry.date), ["2026-04-29"]);
    assert.equal(curated.resonances[0]?.aiCue, "相似的评审受挫后独处平复的时刻。");
    assert.deepEqual(curated.resonances[0]?.followups?.map((item) => item.date), ["2026-05-02"]);
  });
});

describe("AI memory pre-indexing, persistent LRU cache, and instant progressive echoes", () => {
  it("detects reasoning/thinking model names for upfront settings tips", () => {
    assert.equal(isReasoningModelName("kimi-k3"), true);
    assert.equal(isReasoningModelName("kimi-k2.5"), true);
    assert.equal(isReasoningModelName("deepseek-reasoner"), true);
    assert.equal(isReasoningModelName("deepseek-r1"), true);
    assert.equal(isReasoningModelName("o3-mini"), true);
    assert.equal(isReasoningModelName("gemini-2.5-pro-thinking"), true);
    assert.equal(isReasoningModelName("deepseek-chat"), false);
    assert.equal(isReasoningModelName("gpt-4o-mini"), false);
    assert.equal(isReasoningModelName("qwen-plus"), false);
  });

  it("caps persistent AI echo result cache at 200 most recent entries via LRU", () => {
    const oversized: Record<string, CachedAiEchoResult> = {};
    for (let i = 0; i < 230; i += 1) {
      oversized[`Echoed Days/2026-${String(i).padStart(3, "0")}.md`] = {
        cacheKey: `k-${i}`,
        updatedAt: 1000 + i,
        matches: [],
      };
    }
    const pruned = pruneEchoResultCache(oversized, 200);
    assert.equal(Object.keys(pruned).length, 200);
    assert.equal("Echoed Days/2026-000.md" in pruned, false);
    assert.equal("Echoed Days/2026-229.md" in pruned, true);

    const normalized = normalizeAiMemoryCache({
      version: 1,
      memories: {
        "Echoed Days/2026-05-01.md": {
          date: "2026-05-01",
          mtime: 123,
          themes: ["工作压力", "散步"],
          emotion: "低落",
          gist: "评审受挫后散步",
          bestQuote: "沿着河边走了很久。",
          indexedAt: "2026-12-03T00:00:00.000Z",
        },
        "bad.md": { date: "not-a-date", mtime: 1 },
      },
      echoResults: oversized,
    });
    assert.deepEqual(Object.keys(normalized.memories), ["Echoed Days/2026-05-01.md"]);
    assert.equal(Object.keys(normalized.echoResults).length, 200);
  });

  it("selects unindexed entries by lastYear, batch50, and all scopes while respecting mtime", () => {
    const now = new Date(2026, 11, 3, 12, 0, 0);
    const pool = [
      entry("2026-12-02", "calm", { mtime: 100 }),
      entry("2026-06-15", "happy", { mtime: 200 }),
      entry("2024-03-10", "low", { mtime: 300 }),
      ...Array.from({ length: 60 }, (_, idx) => {
        const month = String((idx % 12) + 1).padStart(2, "0");
        const day = String((Math.floor(idx / 12) % 25) + 1).padStart(2, "0");
        const year = idx < 30 ? "2025" : "2023";
        return entry(`${year}-${month}-${day}`, "calm", {
          path: `Echoed Days/bulk-${idx}.md`,
          mtime: 500 + idx,
        });
      }),
    ];
    const memories: Record<string, AiMemoryRecord> = {
      [pool[0]!.path]: {
        path: pool[0]!.path,
        date: pool[0]!.date,
        mtime: 100, // up to date
        themes: ["散步"],
        emotion: "平静",
        gist: "ok",
        bestQuote: "",
        indexedAt: "2026-12-03T00:00:00.000Z",
      },
      [pool[1]!.path]: {
        path: pool[1]!.path,
        date: pool[1]!.date,
        mtime: 150, // stale mtime -> must be re-selected
        themes: ["旧"],
        emotion: "平静",
        gist: "stale",
        bestQuote: "",
        indexedAt: "2026-12-03T00:00:00.000Z",
      },
    };

    const allUnindexed = selectUnindexedEntries(pool, memories, "all", now);
    assert.equal(allUnindexed.some((item) => item.path === pool[0]!.path), false);
    assert.equal(allUnindexed.some((item) => item.path === pool[1]!.path), true);

    const lastYear = selectUnindexedEntries(pool, memories, "lastYear", now);
    assert.equal(lastYear.some((item) => item.date === "2024-03-10"), false);
    assert.equal(lastYear.some((item) => item.date === "2026-06-15"), true);

    const batch50 = selectUnindexedEntries(pool, memories, "batch50", now);
    assert.equal(batch50.length, 50);
  });

  it("estimates remaining seconds and parses batch AI memory extraction JSON", () => {
    assert.equal(estimateRemainingSeconds(0, 10, 0, 3), 30);
    assert.equal(estimateRemainingSeconds(5, 15, 10_000, 3), 20);
    assert.equal(estimateRemainingSeconds(10, 10, 5_000, 3), 0);

    const batch = [
      entry("2026-04-29", "tense", { mtime: 42, body: "评审会结束后心情低落，沿着河边走了很久才慢慢平复。" }),
      entry("2026-05-02", "happy", { mtime: 43, body: "重新拆分方案后推进顺利，晚上和朋友吃了火锅。" }),
    ];
    const prompt = buildAiMemoryBatchMessages(batch, "zh-CN");
    assert.ok(prompt.user.includes("2026-04-29"));
    assert.ok(prompt.user.includes("2026-05-02"));

    const parsed = parseAiMemoryBatchResponse(
      "```json\n" + JSON.stringify({
        items: [
          { date: "2026-04-29", themes: ["评审受挫", "河边散步"], emotion: "低落", gist: "评审被打回后独自散步平复", bestQuote: "沿着河边走了很久" },
          { date: "1999-01-01", themes: ["幻觉"], emotion: "无", gist: "应忽略", bestQuote: "" },
        ],
      }) + "\n```",
      batch,
      "2026-12-03T00:00:00.000Z",
    );
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.path, batch[0]!.path);
    assert.equal(parsed[0]?.mtime, 42);
    assert.deepEqual(parsed[0]?.themes, ["评审受挫", "河边散步"]);
  });

  it("ranks pre-indexed memory cards locally in zero-network mode and serves EchoService.findInstantCurated", async () => {
    const base = entry("2026-12-03", "tense", {
      body: "今天评审受挫，晚上独自去河边散步才缓过来。",
    });
    const hit = entry("2026-04-29", "tense", {
      body: "项目答辩没有通过，一个人吹风散步很久。",
    });
    const followup = entry("2026-05-01", "happy", {
      body: "调整了思路，今天进展很顺。",
    });
    const pool = [base, hit, followup];

    const memories: Record<string, AiMemoryRecord> = {
      [hit.path]: {
        path: hit.path,
        date: hit.date,
        mtime: hit.mtime,
        themes: ["评审受挫", "河边散步"],
        emotion: "低落",
        gist: "项目答辩受挫后独自散步平复",
        bestQuote: "一个人吹风散步很久。",
        indexedAt: "2026-12-03T00:00:00.000Z",
      },
    };
    const localRanked = rankMemoryMatches(base, undefined, pool, memories, 5);
    assert.equal(localRanked.length, 1);
    assert.equal(localRanked[0]?.entry.date, "2026-04-29");

    // 1. Instant Memory Card pass when echo result cache is cold -> needsAiRefinement: true
    const coldAi = {
      isConfigured: () => true,
      getCachedSemanticMatches: async () => null,
      getInstantMemoryMatches: async () => localRanked,
    };
    const coldService = new EchoService(
      {
        listEchoEntries: async () => pool,
        listEntries: async () => pool,
        hydrateBodies: async (items: typeof pool) => items,
      } as never,
      () => DEFAULT_SETTINGS,
      coldAi as never,
    );
    const instantMem = await coldService.findInstantCurated(base);
    assert.equal(instantMem.engine, "memory");
    assert.equal(instantMem.fromCache, false);
    assert.equal(instantMem.needsAiRefinement, true);
    assert.equal(instantMem.resonances[0]?.entry.date, "2026-04-29");
    assert.equal(instantMem.resonances[0]?.reasons[0]?.kind, "ai-memory");
    assert.equal(instantMem.resonances[0]?.aiQuote, "一个人吹风散步很久。");
    assert.deepEqual(instantMem.resonances[0]?.followups?.map((f) => f.date), ["2026-05-01"]);

    // 2. Instant persistent AI cache hit -> engine: "ai", fromCache: true, needsAiRefinement: false
    const warmAi = {
      isConfigured: () => true,
      getCachedSemanticMatches: async () => [{
        date: "2026-04-29",
        quote: "一个人吹风散步很久。",
        cue: "同样在受挫后选择独处散步慢慢消化。",
      }],
      getInstantMemoryMatches: async () => [],
    };
    const warmService = new EchoService(
      {
        listEchoEntries: async () => pool,
        listEntries: async () => pool,
        hydrateBodies: async (items: typeof pool) => items,
      } as never,
      () => DEFAULT_SETTINGS,
      warmAi as never,
    );
    const instantCached = await warmService.findInstantCurated(base);
    assert.equal(instantCached.engine, "ai");
    assert.equal(instantCached.fromCache, true);
    assert.equal(instantCached.needsAiRefinement, false);
    assert.equal(instantCached.resonances[0]?.aiCue, "同样在受挫后选择独处散步慢慢消化。");
  });

  it("sends reasoning_effort=low for kimi-k3/o3, thinking=disabled for kimi-k2.5, and supports custom range + skipped short sentinels", () => {
    const messages = { system: "JSON", user: "Hi" };
    const k3Body = JSON.parse(buildAiChatRequest({
      enabled: true,
      provider: "moonshot",
      baseUrl: "https://api.moonshot.cn/v1",
      model: "kimi-k3",
      apiKey: "sk-test",
    }, messages).body) as Record<string, unknown>;
    assert.equal(k3Body.reasoning_effort, "low");

    const k3Fallback = JSON.parse(buildAiChatRequest({
      enabled: true,
      provider: "moonshot",
      baseUrl: "https://api.moonshot.cn/v1",
      model: "kimi-k3",
      apiKey: "sk-test",
    }, messages, { reasoningEffort: false }).body) as Record<string, unknown>;
    assert.equal("reasoning_effort" in k3Fallback, false);

    const k25Body = JSON.parse(buildAiChatRequest({
      enabled: true,
      provider: "moonshot",
      baseUrl: "https://api.moonshot.cn/v1",
      model: "kimi-k2.5",
      apiKey: "sk-test",
    }, messages).body) as Record<string, unknown>;
    assert.deepEqual(k25Body.thinking, { type: "disabled" });

    const deepseekBody = JSON.parse(buildAiChatRequest({
      enabled: true,
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "sk-test",
    }, messages).body) as Record<string, unknown>;
    assert.equal("reasoning_effort" in deepseekBody, false);
    assert.equal("thinking" in deepseekBody, false);

    // Custom date range selection
    const pool = [
      entry("2025-01-10", "calm"),
      entry("2026-03-15", "happy"),
      entry("2026-06-20", "tense"),
      entry("2026-11-05", "calm"),
    ];
    const customPicked = selectUnindexedEntries(pool, {}, "custom", new Date(2026, 11, 3), {
      start: "2026-03-01",
      end: "2026-07-01",
    });
    assert.deepEqual(customPicked.map((item) => item.date), ["2026-06-20", "2026-03-15"]);

    // Skipped short-entry sentinel persists across normalization and is ignored by rankMemoryMatches
    const normalized = normalizeAiMemoryCache({
      version: 1,
      memories: {
        "Echoed Days/2026-11-05.md": {
          date: "2026-11-05",
          mtime: 99,
          themes: [],
          emotion: "",
          gist: "",
          bestQuote: "",
          skipped: true,
          indexedAt: "2026-12-03T00:00:00.000Z",
        },
      },
      echoResults: {},
    });
    assert.equal(normalized.memories["Echoed Days/2026-11-05.md"]?.skipped, true);
    const shortEntry = entry("2026-11-05", "calm", { path: "Echoed Days/2026-11-05.md", mtime: 99, body: "打卡" });
    assert.equal(selectUnindexedEntries([shortEntry], normalized.memories, "all").length, 0);
    // If edited later (mtime changes), it automatically becomes unindexed again
    const editedEntry = entry("2026-11-05", "calm", { path: "Echoed Days/2026-11-05.md", mtime: 100, body: "今天补充了一整段非常详细的反思记录。" });
    assert.equal(selectUnindexedEntries([editedEntry], normalized.memories, "all").length, 1);
  });

  it("gates individual AI features via isAiFeatureEnabled with backward-compatible normalization and EchoService fallback", async () => {
    // Legacy saved configs omit per-feature booleans and must default all three to true
    const legacyConfigured = normalizeAiEchoSettings({
      enabled: true,
      provider: "moonshot",
      apiKey: "sk-legacy",
    });
    assert.equal(legacyConfigured.echoEnabled, true);
    assert.equal(legacyConfigured.moodReflectionEnabled, true);
    assert.equal(legacyConfigured.habitReflectionEnabled, true);
    assert.equal(isAiFeatureEnabled(legacyConfigured, "echo"), true);
    assert.equal(isAiFeatureEnabled(legacyConfigured, "moodReflection"), true);
    assert.equal(isAiFeatureEnabled(legacyConfigured, "habitReflection"), true);

    // Individual opt-outs act independently without blocking the other features
    const selective = normalizeAiEchoSettings({
      enabled: true,
      provider: "deepseek",
      apiKey: "sk-selective",
      echoEnabled: true,
      moodReflectionEnabled: false,
      habitReflectionEnabled: true,
    });
    assert.equal(isAiFeatureEnabled(selective, "echo"), true);
    assert.equal(isAiFeatureEnabled(selective, "moodReflection"), false);
    assert.equal(isAiFeatureEnabled(selective, "habitReflection"), true);

    // Master switch off or missing API key disables all features
    const masterOff = normalizeAiEchoSettings({
      enabled: false,
      provider: "deepseek",
      apiKey: "sk-selective",
      echoEnabled: true,
      moodReflectionEnabled: true,
      habitReflectionEnabled: true,
    });
    assert.equal(isAiFeatureEnabled(masterOff, "echo"), false);
    assert.equal(isAiFeatureEnabled(masterOff, "moodReflection"), false);
    assert.equal(isAiFeatureEnabled(masterOff, "habitReflection"), false);

    // EchoService respects isEchoEnabled() === false even when API itself isConfigured() === true
    const base = entry("2026-12-04", "calm", {
      body: "傍晚去公园慢跑并喝了杯乌龙茶，呼吸节奏轻松了不少。",
    });
    const offlineMatch = entry("2026-08-19", "calm", {
      body: "周末傍晚在公园慢跑，回来泡了一壶乌龙茶，整个人慢慢静下来。",
    });
    const pool = [base, offlineMatch];
    let aiFindCalled = false;
    const partialAi = {
      isConfigured: () => true,
      isEchoEnabled: () => false,
      getCachedSemanticMatches: async () => [{ date: "2026-08-19", quote: "cached", cue: "cue" }],
      getInstantMemoryMatches: async () => [],
      findSemanticMatches: async () => {
        aiFindCalled = true;
        return { status: "ok" as const, matches: [] };
      },
    };
    const echoService = new EchoService(
      {
        listEchoEntries: async () => pool,
        listEntries: async () => pool,
        hydrateBodies: async (items: typeof pool) => items,
      } as never,
      () => DEFAULT_SETTINGS,
      partialAi as never,
    );

    const instant = await echoService.findInstantCurated(base);
    assert.equal(instant.engine, "offline");
    assert.equal(instant.needsAiRefinement, false);

    const curated = await echoService.findCurated(base);
    assert.equal(curated.engine, "offline");
    assert.equal(aiFindCalled, false);
  });
});

describe("Past-only chronological direction and non-adjacent echo spacing (v1.0.3)", () => {
  it("never surfaces future entries (after base date) across offline, anniversary, memory, AI candidate pool, AI parser, or follow-ups", async () => {
    const base = entry("2026-10-21", "angry", {
      tags: ["family"],
      body: "今天看到奶奶吃饭说晚上不吃肉，只吃青菜红薯，不知为了健康完全放弃口腹之欲是否值得。",
    });
    const earlierMatch = entry("2026-10-18", "angry", {
      tags: ["family"],
      body: "陪奶奶吃晚饭聊起忌口和青菜红薯，心里也反复琢磨口腹之欲与健康。",
    });
    const futureAfterBase = entry("2026-11-29", "happy", {
      tags: ["family"],
      body: "今天给奶奶做饭三个菜全部吃光，青菜红薯也吃得很开心。",
    });
    const followupPast = entry("2026-10-20", "calm", {
      body: "两天后又去看奶奶，聊起吃饭的事轻松了许多。",
    });
    const followupAfterBase = entry("2026-10-22", "happy", {
      body: "基准日之后的记录，绝不应作为 10 月 18 日回响的后续出现。",
    });
    const futureAnniversary = entry("2027-10-21", "calm", {
      body: "明年同月同日，绝不应出现在 2026-10-21 的往年今日中。",
    });
    const pastAnniversary = entry("2025-10-21", "calm", {
      body: "去年今天傍晚在家炖了一锅汤。",
    });

    const pool = [base, earlierMatch, futureAfterBase, followupPast, followupAfterBase, futureAnniversary, pastAnniversary];

    // 1. AI candidate pool must exclude future dates and 1-day-adjacent yesterday (2026-10-20)
    const aiPool = selectAiCandidatePool(base, pool, 10);
    assert.equal(aiPool.some((item) => item.entry.date >= base.date), false);
    assert.equal(aiPool.some((item) => item.entry.date === "2026-10-20"), false);
    assert.equal(aiPool.some((item) => item.entry.date === "2026-10-18"), true);

    // 2. Memory card ranking must exclude future dates and 1-day-adjacent yesterday
    const memories: Record<string, AiMemoryRecord> = {
      [base.path]: { path: base.path, date: base.date, mtime: 1, themes: ["奶奶吃饭", "口腹之欲"], emotion: "烦躁", gist: "思考健康与口腹之欲", bestQuote: "", indexedAt: "2026-12-01T00:00:00Z" },
      [earlierMatch.path]: { path: earlierMatch.path, date: earlierMatch.date, mtime: 1, themes: ["奶奶吃饭", "口腹之欲"], emotion: "烦躁", gist: "聊起忌口", bestQuote: "", indexedAt: "2026-12-01T00:00:00Z" },
      [followupPast.path]: { path: followupPast.path, date: followupPast.date, mtime: 1, themes: ["奶奶吃饭", "口腹之欲"], emotion: "平静", gist: "昨天刚写", bestQuote: "", indexedAt: "2026-12-01T00:00:00Z" },
      [futureAfterBase.path]: { path: futureAfterBase.path, date: futureAfterBase.date, mtime: 1, themes: ["奶奶吃饭", "口腹之欲"], emotion: "开心", gist: "未来三个菜吃光", bestQuote: "", indexedAt: "2026-12-01T00:00:00Z" },
    };
    const memMatches = rankMemoryMatches(base, memories[base.path], pool, memories, 6);
    assert.deepEqual(memMatches.map((item) => item.entry.date), ["2026-10-18"]);

    // 3. Offline EchoService + curated AI defense-in-depth + followups capped before baseDate
    const fakeAiReturningFuture = {
      isConfigured: () => true,
      findSemanticMatches: async () => ({
        status: "ok" as const,
        matches: [
          { date: "2026-11-29", quote: "三个菜全部吃光", cue: "错误未来日期" },
          { date: "2026-10-20", quote: "两天后又去看奶奶", cue: "紧邻基准日前一天" },
          { date: "2026-10-18", quote: "聊起忌口和青菜红薯", cue: "10月18日已有类似思考，三天后再次浮现。" },
        ],
      }),
    };
    const service = new EchoService(
      {
        listEchoEntries: async () => pool,
        listEntries: async () => pool,
        hydrateBodies: async (items: typeof pool) => items,
      } as never,
      () => DEFAULT_SETTINGS,
      fakeAiReturningFuture as never,
    );

    const anniversaries = await service.find(base, "anniversary");
    assert.deepEqual(anniversaries.map((item) => item.date), ["2025-10-21"]);

    const superMatches = await service.find(base, "super");
    assert.equal(superMatches.some((item) => item.date >= base.date), false);

    const curated = await service.findCurated(base);
    assert.deepEqual(curated.anniversaries.map((item) => item.entry.date), ["2025-10-21"]);
    assert.deepEqual(curated.resonances.map((item) => item.entry.date), ["2026-10-18"]);
    assert.deepEqual(curated.resonances[0]?.followups?.map((item) => item.date), ["2026-10-20"]);
  });

  it("enforces non-consecutive date spacing on Dec 1 anchor with 11-01, 11-08, 11-27, 11-28, and 11-30 candidates", () => {
    const baseDate = "2026-12-01";
    const allowed = new Set(["2026-11-01", "2026-11-08", "2026-11-27", "2026-11-28", "2026-11-30"]);
    const rawForward = JSON.stringify({
      matches: [
        { date: "2026-11-01", quote: "q1", cue: "c1" },
        { date: "2026-11-08", quote: "q2", cue: "c2" },
        { date: "2026-11-27", quote: "q3", cue: "c3" },
        { date: "2026-11-28", quote: "q4", cue: "c4" },
        { date: "2026-11-30", quote: "q5", cue: "c5" },
      ],
    });
    assert.deepEqual(
      parseAiEchoResponse(rawForward, allowed, 3, baseDate).map((item) => item.date),
      ["2026-11-01", "2026-11-08", "2026-11-27"],
    );

    const rawReverse = JSON.stringify({
      matches: [
        { date: "2026-11-30", quote: "q5", cue: "c5" },
        { date: "2026-11-28", quote: "q4", cue: "c4" },
        { date: "2026-11-27", quote: "q3", cue: "c3" },
        { date: "2026-11-08", quote: "q2", cue: "c2" },
        { date: "2026-11-01", quote: "q1", cue: "c1" },
      ],
    });
    assert.deepEqual(
      parseAiEchoResponse(rawReverse, allowed, 3, baseDate).map((item) => item.date),
      ["2026-11-28", "2026-11-08", "2026-11-01"],
    );

    assert.deepEqual(
      selectNonAdjacentEchoes(["2026-11-30", "2026-11-28", "2026-11-27", "2026-11-08", "2026-11-01"], (d) => d, baseDate, 3),
      ["2026-11-28", "2026-11-08", "2026-11-01"],
    );
  });

  it("includes chronological direction, days-earlier hints, and non-consecutive date rules in bilingual AI prompts", () => {
    const base = entry("2026-12-01", "calm", { body: "整理这一年的工作复盘和阅读笔记。" });
    const cand = entry("2026-11-01", "calm", { body: "开始重新规划阅读和复盘节奏。" });
    const zh = buildAiEchoMessages(base, [{ entry: cand, excerpt: cand.body }], "zh-CN");
    const en = buildAiEchoMessages(base, [{ entry: cand, excerpt: cand.body }], "en");

    assert.match(zh.system, /不连续日期原则/);
    assert.match(zh.system, /严禁颠倒先后因果/);
    assert.match(zh.user, /早于基准日 30 天/);
    assert.match(en.system, /Non-consecutive date rule/);
    assert.match(en.system, /never reverse cause and effect/i);
    assert.match(en.user, /30 days earlier/);
  });
});
