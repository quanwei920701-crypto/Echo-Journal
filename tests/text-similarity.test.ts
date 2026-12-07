import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { daysBetweenDates } from "../src/domain/echo";
import {
  buildContextualSnippet,
  plainJournalText,
  rankSimilarDocuments,
  tokenizeDocument,
} from "../src/domain/text-similarity";
import { EchoService } from "../src/services/echo-service";
import { DEFAULT_SETTINGS } from "../src/services/settings";
import { entry } from "./fixtures";

describe("bilingual text similarity and contextual snippets", () => {
  it("strips Markdown syntax, URLs, code blocks, and heading dates while preserving prose", () => {
    const raw = [
      "---",
      "journal_date: 2026-09-12",
      "---",
      "# 2026-09-12",
      "```ts",
      "const ignored = 123;",
      "```",
      "Read [[Books/Dune|Dune]] and checked https://example.com before brewing pour-over coffee.",
    ].join("\n");
    const plain = plainJournalText(raw);
    assert.equal(plain.includes("const ignored"), false);
    assert.equal(plain.includes("https://example.com"), false);
    assert.equal(plain.includes("Dune"), true);

    const doc = tokenizeDocument(raw);
    assert.equal(doc.termFrequencies.has("2026-09-12"), false);
    assert.equal(doc.termFrequencies.has("coffee"), true);
    assert.equal(doc.termFrequencies.has("dune"), true);
  });

  it("merges contiguous Chinese phrases and matches Chinese entries without tags or links", () => {
    const docs = [
      { id: "base", doc: tokenizeDocument("周末午后在阳台冲了一杯手冲咖啡，顺便听黑胶唱片整理书架。") },
      { id: "match", doc: tokenizeDocument("下雨天不想出门，给自己做了手冲咖啡，打开黑胶唱片放松了一下午。") },
      { id: "other1", doc: tokenizeDocument("上午开了产品评审会，下午修完数据库迁移脚本。") },
      { id: "other2", doc: tokenizeDocument("去公园跑了五公里，晚上煮了番茄鸡蛋面。") },
    ];
    const matches = rankSimilarDocuments("base", docs[0]!.doc, docs);
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.id, "match");
    assert.ok(matches[0]?.sharedTerms.includes("手冲咖啡"));
    assert.ok(matches[0]?.sharedTerms.includes("黑胶唱片"));
  });

  it("matches English journal entries by shared topics via BM25", () => {
    const docs = [
      { id: "base", doc: tokenizeDocument("Practiced sourdough baking and adjusted fermentation temperature overnight.") },
      { id: "match", doc: tokenizeDocument("My sourdough starter was lively and fermentation went smoothly during baking.") },
      { id: "other", doc: tokenizeDocument("Fixed bicycle brakes and cycled across the suspension bridge.") },
    ];
    const matches = rankSimilarDocuments("base", docs[0]!.doc, docs);
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.id, "match");
    assert.ok(matches[0]?.sharedTerms.includes("sourdough"));
  });

  it("builds contextual snippets centered around late keyword matches with highlight segments", () => {
    const prefix = "Early morning routine went smoothly without anything unusual happening around the house. ".repeat(3);
    const body = `${prefix}Later we brewed Ethiopian espresso beans at the riverside cafe and talked for hours.`;
    const segments = buildContextualSnippet(body, ["espresso", "riverside"], 90);
    const fullText = segments.map((segment) => segment.text).join("");
    const highlighted = segments.filter((segment) => segment.highlight).map((segment) => segment.text.toLowerCase());

    assert.equal(fullText.startsWith("…"), true);
    assert.ok(highlighted.includes("espresso"));
    assert.ok(highlighted.includes("riverside"));
  });

  it("does not recall unrelated English entries via common stopwords like 'and' in Chinese-heavy vaults", () => {
    const chineseDocs = Array.from({ length: 12 }, (_, i) => ({
      id: `zh-${i}`,
      doc: tokenizeDocument(`今天去公园散步买菜做饭看书整理房间第${i}次记录生活日常。`),
    }));
    const base = {
      id: "en-today",
      doc: tokenizeDocument("Apples and oranges are sweet, but anyone can pick all or any fruit."),
    };
    const unrelated = {
      id: "en-old",
      doc: tokenizeDocument("Bridges and tunnels are concrete, but engineers can inspect all or any span."),
    };
    const matches = rankSimilarDocuments("en-today", base.doc, [base, unrelated, ...chineseDocs]);
    assert.equal(matches.length, 0);
  });

  it("ranks 500 documents rapidly in memory", () => {
    const docs = Array.from({ length: 500 }, (_, i) => ({
      id: `doc-${i}`,
      doc: tokenizeDocument(
        i === 0 || i === 42
          ? "Spent the evening stargazing with a telescope on the mountain ridge near the observatory."
          : `Routine workday note number ${i} reviewing quarterly spreadsheets and errands.`,
      ),
    }));
    const started = performance.now();
    const matches = rankSimilarDocuments("doc-0", docs[0]!.doc, docs);
    assert.equal(matches[0]?.id, "doc-42");
    assert.ok(performance.now() - started < 500);
  });
});

describe("explainable EchoService.findDetailed", () => {
  it("computes signed daysDelta for past and future relative dates", () => {
    assert.equal(daysBetweenDates("2026-09-12", "2026-02-06"), 218);
    assert.equal(daysBetweenDates("2025-05-01", "2025-05-11"), -10);
  });

  it("surfaces explainable topic matches with daysDelta, shared terms, and bonus same-mood reason", async () => {
    const base = entry("2026-09-12", "tense", {
      body: "准备季度汇报压力很大，反复核对架构评审和上线清单。",
    });
    const pastTopicSameMood = entry("2026-02-06", "tense", {
      body: "明天要参加架构评审，把上线清单重新检查了一遍，还是有点焦虑。",
    });
    const externalTopic = {
      ...entry("2025-08-01", undefined, {
        path: "Daily Notes/2025-08-01.md",
        body: "完成了架构评审和上线清单，终于松了一口气。",
      }),
      source: "external" as const,
    };
    const unrelated = entry("2026-09-01", "happy", {
      body: "去海边骑行吹风，吃了一顿丰盛的海鲜晚餐。",
    });

    const pool = [base, pastTopicSameMood, externalTopic, unrelated];
    const service = new EchoService(
      {
        listEntries: async () => [base, pastTopicSameMood, unrelated],
        listEchoEntries: async () => pool,
        hydrateBodies: async (items: typeof pool) => items,
      } as never,
      () => DEFAULT_SETTINGS,
    );

    const matches = await service.findDetailed(base, "super");
    assert.equal(matches.length, 2);

    const managedMatch = matches.find((item) => item.entry.date === "2026-02-06");
    assert.ok(managedMatch);
    assert.equal(managedMatch.daysDelta, 218);
    assert.ok(managedMatch.reasons.some((reason) => reason.kind === "shared-terms" && reason.terms.includes("架构评审")));
    assert.ok(managedMatch.reasons.some((reason) => reason.kind === "same-mood" && reason.moodId === "tense"));

    const externalMatch = matches.find((item) => item.entry.source === "external");
    assert.ok(externalMatch);
    assert.ok(externalMatch.reasons.some((reason) => reason.kind === "shared-terms"));
    assert.equal(externalMatch.reasons.some((reason) => reason.kind === "same-mood"), false);
  });

  it("renders highlights in EchoView using safe DOM APIs without innerHTML", () => {
    const viewSource = readFileSync("src/views/echo-view.ts", "utf8");
    assert.equal(viewSource.includes("innerHTML"), false);
    assert.match(viewSource, /createEl\("mark"/);
  });
});
