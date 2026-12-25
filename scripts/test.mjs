import esbuild from "esbuild";
import { mkdir, readdir, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const outputDirectory = resolve(".test-build");
if (!outputDirectory.startsWith(resolve("."))) throw new Error("Unsafe test output path");
await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
const obsidianMockCode = `
export class TAbstractFile {
  constructor() {
    this.path = "";
    this.name = "";
    this.parent = null;
  }
}
export class TFile extends TAbstractFile {
  constructor() {
    super();
    this.basename = "";
    this.extension = "md";
    this.stat = { ctime: 0, mtime: 0, size: 0 };
  }
}
export class TFolder extends TAbstractFile {
  constructor() {
    super();
    this.children = [];
  }
}
export class App {}
export function normalizePath(value) {
  return String(value).replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/+|\\/+$/g, "");
}
export function getAllTags(cache) {
  if (!cache || typeof cache !== "object") return [];
  const tags = [];
  if (Array.isArray(cache.tags)) {
    for (const item of cache.tags) {
      if (item && typeof item.tag === "string") tags.push(item.tag);
    }
  }
  const fmTags = cache.frontmatter?.tags;
  if (Array.isArray(fmTags)) {
    for (const item of fmTags) {
      if (typeof item === "string") tags.push(item.startsWith("#") ? item : "#" + item);
    }
  }
  return tags;
}
function parseScalar(raw) {
  const value = raw.trim();
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~" || value === "") return null;
  if (value === "[]") return [];
  if (/^-?\\d+(\\.\\d+)?$/.test(value)) return Number(value);
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    const inner = value.slice(1, -1);
    return value.startsWith('"') ? inner.replace(/\\\\"/g, '"').replace(/\\\\\\\\/g, "\\\\") : inner.replace(/''/g, "'");
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseScalar(part));
  }
  return value;
}
export function parseYaml(yaml) {
  const result = {};
  let currentKey = null;
  const lines = String(yaml).split(/\\r?\\n/);
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const itemMatch = /^\\s+-\\s*(.*)$/.exec(line);
    if (itemMatch && currentKey) {
      if (!Array.isArray(result[currentKey])) result[currentKey] = [];
      result[currentKey].push(parseScalar(itemMatch[1]));
      continue;
    }
    const kvMatch = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    const rest = kvMatch[2].trim();
    if (rest === "") {
      result[key] = [];
      currentKey = key;
    } else {
      result[key] = parseScalar(rest);
      currentKey = null;
    }
  }
  return result;
}
function formatScalar(value) {
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (value === null || value === undefined) return "null";
  const text = String(value);
  if (text === "" || /[:#\\n\\r"'\\[\\]]/.test(text) || /^(true|false|null|~|-?\\d)/.test(text)) {
    return '"' + text.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"') + '"';
  }
  return text;
}
export function stringifyYaml(obj) {
  const lines = [];
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(key + ": []");
      } else {
        lines.push(key + ":");
        for (const item of value) lines.push("  - " + formatScalar(item));
      }
    } else {
      lines.push(key + ": " + formatScalar(value));
    }
  }
  return lines.join("\\n") + "\\n";
}
`;

const obsidianMockPlugin = {
  name: "obsidian-mock",
  setup(build) {
    build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "obsidian-mock" }));
    build.onLoad({ filter: /.*/, namespace: "obsidian-mock" }, () => ({ contents: obsidianMockCode, loader: "js" }));
  },
};

await esbuild.build({
  entryPoints: ["tests/date.test.ts", "tests/habits.test.ts", "tests/habit-records.test.ts", "tests/reflections.test.ts", "tests/sha256.test.ts", "tests/stats.test.ts", "tests/radar.test.ts", "tests/mood-timeline.test.ts", "tests/mood-curve.test.ts", "tests/timeline-axis.test.ts", "tests/report-colors.test.ts", "tests/report-ui.test.ts", "tests/settings-migration.test.ts", "tests/echo.test.ts", "tests/external-daily-notes.test.ts", "tests/integrity.test.ts", "tests/journal-index.test.ts", "tests/drafts-and-prompts.test.ts", "tests/change-entry-date.test.ts", "tests/qa-regressions.test.ts", "tests/ai-echo.test.ts", "tests/e2e-full-suite.test.ts", "tests/moods.test.ts", "tests/calendar-navigation.test.ts", "tests/flow.test.ts", "tests/i18n.test.ts", "tests/protocol.test.ts", "tests/mobile-layout.test.ts", "tests/mobile-startup.test.ts", "tests/text-similarity.test.ts", "tests/wiki-links.test.ts", "tests/health.test.ts", "tests/settled.test.ts"],
  bundle: true,
  splitting: false,
  platform: "node",
  format: "esm",
  outdir: outputDirectory,
  plugins: [obsidianMockPlugin],
  logLevel: "silent",
});
const testFiles = (await readdir(outputDirectory))
  .filter((file) => file.endsWith(".js"))
  .sort()
  .map((file) => resolve(outputDirectory, file));
const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...testFiles], { stdio: "inherit" });
await rm(outputDirectory, { recursive: true, force: true });
process.exit(result.status ?? 1);
