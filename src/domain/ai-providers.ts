import { isLocalDate } from "./date";
import { daysBetweenDates, selectNonAdjacentEchoes } from "./echo";
import type { AiEchoSettings, AiProviderId, JournalEntry, LocalDate } from "./models";
import { displayMoodLabel } from "./moods";
import { plainJournalText, rankSimilarDocuments, tokenizeDocument } from "./text-similarity";
import { aiEchoPromptTemplate } from "../i18n/ai-prompts";
import type { AppLocale } from "../i18n";

export type AiProtocol = "openai" | "anthropic" | "gemini";

export interface AiProviderPreset {
  readonly id: AiProviderId;
  readonly label: string;
  readonly protocol: AiProtocol;
  readonly defaultBaseUrl: string;
  readonly defaultModel: string;
  readonly requiresApiKey: boolean;
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: "moonshot",
    label: "Moonshot (Kimi)",
    protocol: "openai",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k3",
    requiresApiKey: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    requiresApiKey: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    protocol: "openai",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    requiresApiKey: true,
  },
  {
    id: "qwen",
    label: "Qwen (DashScope)",
    protocol: "openai",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    requiresApiKey: true,
  },
  {
    id: "zhipu",
    label: "Zhipu GLM",
    protocol: "openai",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-flash",
    requiresApiKey: true,
  },
  {
    id: "claude",
    label: "Anthropic Claude",
    protocol: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-3-5-haiku-latest",
    requiresApiKey: true,
  },
  {
    id: "gemini",
    label: "Google Gemini",
    protocol: "gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash",
    requiresApiKey: true,
  },
  {
    id: "ollama",
    label: "Ollama (Local)",
    protocol: "openai",
    defaultBaseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5:7b",
    requiresApiKey: false,
  },
  {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    protocol: "openai",
    defaultBaseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-14B-Instruct",
    requiresApiKey: true,
  },
] as const;

const PRESET_MAP = new Map<AiProviderId, AiProviderPreset>(
  AI_PROVIDER_PRESETS.map((preset) => [preset.id, preset]),
);

export function getAiProviderPreset(id: AiProviderId): AiProviderPreset {
  return PRESET_MAP.get(id) ?? AI_PROVIDER_PRESETS[0]!;
}

export function defaultAiEchoSettings(): AiEchoSettings {
  const preset = getAiProviderPreset("moonshot");
  return {
    enabled: false,
    provider: preset.id,
    baseUrl: preset.defaultBaseUrl,
    model: preset.defaultModel,
    apiKey: "",
    autoBackgroundDrip: true,
    indexPromptDismissed: false,
    echoEnabled: true,
    moodReflectionEnabled: true,
    habitReflectionEnabled: true,
  };
}

function isProviderId(value: unknown): value is AiProviderId {
  return typeof value === "string" && PRESET_MAP.has(value as AiProviderId);
}

export function normalizeAiEchoSettings(raw: unknown): AiEchoSettings {
  const defaults = defaultAiEchoSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaults;
  const record = raw as Record<string, unknown>;
  const provider = isProviderId(record.provider) ? record.provider : defaults.provider;
  const preset = getAiProviderPreset(provider);
  const baseUrl = typeof record.baseUrl === "string" && record.baseUrl.trim()
    ? record.baseUrl.trim().replace(/\/+$/, "")
    : preset.defaultBaseUrl;
  const model = typeof record.model === "string" && record.model.trim()
    ? record.model.trim()
    : preset.defaultModel;
  const apiKey = typeof record.apiKey === "string" ? record.apiKey.trim() : "";
  return {
    enabled: record.enabled === true,
    provider,
    baseUrl,
    model,
    apiKey,
    autoBackgroundDrip: record.autoBackgroundDrip !== false,
    indexPromptDismissed: record.indexPromptDismissed === true,
    echoEnabled: record.echoEnabled !== false,
    moodReflectionEnabled: record.moodReflectionEnabled !== false,
    habitReflectionEnabled: record.habitReflectionEnabled !== false,
  };
}

export function isAiEchoConfigured(settings: AiEchoSettings | undefined): boolean {
  if (!settings?.enabled) return false;
  if (!settings.baseUrl.trim() || !settings.model.trim()) return false;
  const preset = getAiProviderPreset(settings.provider);
  if (preset.requiresApiKey && !settings.apiKey.trim()) return false;
  return true;
}

export type AiFeatureKind = "echo" | "moodReflection" | "habitReflection";

export function isAiFeatureEnabled(
  settings: AiEchoSettings | undefined,
  feature: AiFeatureKind,
): boolean {
  if (!isAiEchoConfigured(settings)) return false;
  if (feature === "echo") return settings?.echoEnabled !== false;
  if (feature === "moodReflection") return settings?.moodReflectionEnabled !== false;
  return settings?.habitReflectionEnabled !== false;
}

export interface AiChatRequestSpec {
  readonly url: string;
  readonly method: "POST";
  readonly headers: Record<string, string>;
  readonly body: string;
}

export interface AiChatMessages {
  readonly system: string;
  readonly user: string;
}

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

const REASONING_EFFORT_MODEL_RE = /(?:^kimi[-_]?k3(?:[.\-_]|$)|^o[34](?:[-_]|$))/i;
const THINKING_TOGGLE_MODEL_RE = /^kimi[-_]?k2\.[56](?:[-_]|$)/i;

export function supportsReasoningEffortParam(model: string): boolean {
  return REASONING_EFFORT_MODEL_RE.test(model.trim());
}

export function supportsThinkingDisabledParam(model: string): boolean {
  return THINKING_TOGGLE_MODEL_RE.test(model.trim());
}

export function buildAiChatRequest(
  settings: AiEchoSettings,
  messages: AiChatMessages,
  options: { maxTokens?: number; reasoningEffort?: "low" | "high" | "max" | false } = {},
): AiChatRequestSpec {
  const preset = getAiProviderPreset(settings.provider);
  const base = trimTrailingSlash(settings.baseUrl || preset.defaultBaseUrl);
  const maxTokens = options.maxTokens ?? 1200;

  if (preset.protocol === "anthropic") {
    const url = base.endsWith("/messages") ? base : `${base}/messages`;
    return {
      url,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": settings.apiKey.trim(),
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: settings.model.trim(),
        max_tokens: maxTokens,
        system: messages.system,
        messages: [{ role: "user", content: messages.user }],
      }),
    };
  }

  if (preset.protocol === "gemini") {
    const model = encodeURIComponent(settings.model.trim());
    const url = `${base}/models/${model}:generateContent`;
    return {
      url,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": settings.apiKey.trim(),
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: messages.system }] },
        contents: [{ role: "user", parts: [{ text: messages.user }] }],
        generationConfig: {
          maxOutputTokens: maxTokens,
          responseMimeType: "application/json",
        },
      }),
    };
  }

  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  }
  const modelName = settings.model.trim();
  const bodyPayload: Record<string, unknown> = {
    model: modelName,
    messages: [
      { role: "system", content: messages.system },
      { role: "user", content: messages.user },
    ],
  };
  if (options.maxTokens !== undefined) {
    bodyPayload.max_tokens = maxTokens;
  }
  if (options.reasoningEffort !== false) {
    if (supportsReasoningEffortParam(modelName)) {
      bodyPayload.reasoning_effort = options.reasoningEffort ?? "low";
    } else if (supportsThinkingDisabledParam(modelName)) {
      bodyPayload.thinking = { type: "disabled" };
    }
  }
  return {
    url,
    method: "POST",
    headers,
    body: JSON.stringify(bodyPayload),
  };
}

export function extractAiChatText(protocol: AiProtocol, payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const data = payload as Record<string, unknown>;

  if (protocol === "anthropic") {
    const content = Array.isArray(data.content) ? data.content : [];
    const texts: string[] = [];
    for (const block of content) {
      if (block && typeof block === "object" && (block as Record<string, unknown>).type === "text") {
        const text = (block as Record<string, unknown>).text;
        if (typeof text === "string") texts.push(text);
      }
    }
    return texts.join("\n").trim();
  }

  if (protocol === "gemini") {
    const candidates = Array.isArray(data.candidates) ? data.candidates : [];
    const first = candidates[0] as Record<string, unknown> | undefined;
    const content = first?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const texts: string[] = [];
    for (const part of parts) {
      if (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string") {
        texts.push((part as Record<string, unknown>).text as string);
      }
    }
    return texts.join("\n").trim();
  }

  const choices = Array.isArray(data.choices) ? data.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = first?.message as Record<string, unknown> | undefined;
  if (typeof message?.content === "string") return message.content.trim();
  if (Array.isArray(message?.content)) {
    return message.content
      .map((part) => (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string"
        ? (part as Record<string, unknown>).text as string
        : ""))
      .join("\n")
      .trim();
  }
  return "";
}

export interface AiCandidateItem {
  readonly entry: JournalEntry;
  readonly excerpt: string;
}

function cleanExcerpt(body: string, maxChars: number): string {
  const plain = plainJournalText(body);
  if (plain.length <= maxChars) return plain;
  return `${plain.slice(0, maxChars).trimEnd()}…`;
}

/**
 * Selects a compact, high-signal shortlist of candidate past entries (up to 24)
 * so single-key Chat models (Kimi / DeepSeek / Claude / Gemini / Ollama) can
 * perform genuine semantic & emotional resonance selection within ~2k-3.5k tokens.
 */
export function selectAiCandidatePool(
  base: JournalEntry,
  pool: readonly JournalEntry[],
  maxCandidates = 24,
): AiCandidateItem[] {
  const eligible = pool.filter(
    (entry) =>
      entry.path !== base.path
      && daysBetweenDates(base.date, entry.date) >= 2
      && plainJournalText(entry.body).length >= 12,
  );
  if (eligible.length === 0) return [];

  const picked = new Map<string, JournalEntry>();
  const add = (entry: JournalEntry): void => {
    if (picked.size >= maxCandidates || picked.has(entry.path)) return;
    picked.set(entry.path, entry);
  };

  // 1. Direct links & shared tags first
  const baseTags = new Set(base.tags);
  for (const entry of eligible) {
    if (base.links.includes(entry.path) || entry.links.includes(base.path)) add(entry);
  }
  for (const entry of eligible) {
    if (entry.tags.some((tag) => baseTags.has(tag))) add(entry);
  }

  // 2. Loose lexical recall (up to 10 entries)
  const baseDoc = tokenizeDocument(base.body);
  const corpus = [
    { id: base.path, doc: baseDoc },
    ...eligible.map((entry) => ({ id: entry.path, doc: tokenizeDocument(entry.body) })),
  ];
  const lexical = rankSimilarDocuments(base.path, baseDoc, corpus, { maxResults: 10, relaxed: true });
  const byPath = new Map(eligible.map((entry) => [entry.path, entry]));
  for (const match of lexical) {
    const entry = byPath.get(match.id);
    if (entry) add(entry);
  }

  // 3. Same-mood entries spaced across time (if base has a mood)
  if (base.frontmatter.mood_id && base.source !== "external") {
    const sameMood = eligible
      .filter((entry) => entry.source !== "external" && entry.frontmatter.mood_id === base.frontmatter.mood_id)
      .sort((a, b) => b.date.localeCompare(a.date));
    const step = Math.max(1, Math.floor(sameMood.length / 6));
    for (let i = 0; i < sameMood.length && picked.size < Math.min(maxCandidates, 18); i += step) {
      add(sameMood[i]!);
    }
  }

  // 4. Fill remaining slots with evenly sampled historical entries across the full timeline
  const chronological = [...eligible].sort((a, b) => b.date.localeCompare(a.date));
  const remainingSlots = maxCandidates - picked.size;
  if (remainingSlots > 0 && chronological.length > 0) {
    const stride = Math.max(1, Math.floor(chronological.length / remainingSlots));
    for (let i = 0; i < chronological.length && picked.size < maxCandidates; i += stride) {
      add(chronological[i]!);
    }
    for (const entry of chronological) {
      if (picked.size >= maxCandidates) break;
      add(entry);
    }
  }

  return [...picked.values()].map((entry) => ({
    entry,
    excerpt: cleanExcerpt(entry.body, 220),
  }));
}

export function buildAiEchoMessages(
  base: JournalEntry,
  candidates: readonly AiCandidateItem[],
  locale: AppLocale,
): AiChatMessages {
  const template = aiEchoPromptTemplate(locale);
  const baseMood = displayMoodLabel([], base.frontmatter.mood_id, base.frontmatter.mood_label, locale) || "-";
  const baseExcerpt = cleanExcerpt(base.body, 600);
  const candidateLines = candidates.map((item) => {
    const mood = displayMoodLabel([], item.entry.frontmatter.mood_id, item.entry.frontmatter.mood_label, locale) || "-";
    const daysEarlier = daysBetweenDates(base.date, item.entry.date);
    const timeHint = daysEarlier > 0 ? `${template.formatDaysEarlier(daysEarlier)}; ` : "";
    return `- [${item.entry.date}] (${timeHint}mood: ${mood}): ${item.excerpt}`;
  });
  const user = [
    template.userIntro,
    `[${base.date}] (mood: ${baseMood}): ${baseExcerpt}`,
    "",
    template.candidatesHeading,
    ...candidateLines,
    "",
    template.instructions,
  ].join("\n");
  return { system: template.system, user };
}

export interface ParsedAiEchoMatch {
  readonly date: LocalDate;
  readonly quote: string;
  readonly cue: string;
}

function extractJsonObject(rawText: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const body = (fenced?.[1] ?? rawText).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start >= 0 && end > start) return body.slice(start, end + 1);
  return body;
}

export function parseAiEchoResponse(
  rawText: string,
  allowedDates: ReadonlySet<LocalDate>,
  maxMatches = 3,
  baseDate?: LocalDate,
): ParsedAiEchoMatch[] {
  const jsonText = extractJsonObject(rawText);
  if (!jsonText) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rawMatches = (parsed as Record<string, unknown>).matches;
  if (!Array.isArray(rawMatches)) return [];

  const seen = new Set<LocalDate>();
  const results: ParsedAiEchoMatch[] = [];
  for (const item of rawMatches) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const date = typeof record.date === "string" ? record.date.trim() : "";
    if (!isLocalDate(date) || !allowedDates.has(date) || seen.has(date)) continue;
    const cue = typeof record.cue === "string" ? record.cue.trim().slice(0, 140) : "";
    const quote = typeof record.quote === "string" ? record.quote.trim().slice(0, 180) : "";
    if (!cue && !quote) continue;
    seen.add(date);
    results.push({ date, quote, cue });
    if (!baseDate && results.length >= maxMatches) break;
  }
  if (baseDate) {
    return selectNonAdjacentEchoes(results, (item) => item.date, baseDate, maxMatches);
  }
  return results;
}
