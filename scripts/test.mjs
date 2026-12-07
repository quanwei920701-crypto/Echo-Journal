import esbuild from "esbuild";
import { mkdir, readdir, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const outputDirectory = resolve(".test-build");
if (!outputDirectory.startsWith(resolve("."))) throw new Error("Unsafe test output path");
await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
await esbuild.build({
  entryPoints: ["tests/date.test.ts", "tests/habits.test.ts", "tests/habit-records.test.ts", "tests/reflections.test.ts", "tests/sha256.test.ts", "tests/stats.test.ts", "tests/radar.test.ts", "tests/mood-timeline.test.ts", "tests/mood-curve.test.ts", "tests/timeline-axis.test.ts", "tests/report-colors.test.ts", "tests/report-ui.test.ts", "tests/settings-migration.test.ts", "tests/echo.test.ts", "tests/external-daily-notes.test.ts", "tests/integrity.test.ts", "tests/journal-index.test.ts", "tests/drafts-and-prompts.test.ts", "tests/qa-regressions.test.ts", "tests/ai-echo.test.ts", "tests/e2e-full-suite.test.ts", "tests/moods.test.ts", "tests/calendar-navigation.test.ts", "tests/flow.test.ts", "tests/i18n.test.ts", "tests/protocol.test.ts", "tests/mobile-layout.test.ts", "tests/mobile-startup.test.ts", "tests/text-similarity.test.ts", "tests/wiki-links.test.ts", "tests/health.test.ts", "tests/settled.test.ts"],
  bundle: true,
  splitting: false,
  platform: "node",
  format: "esm",
  outdir: outputDirectory,
  external: ["obsidian"],
  logLevel: "silent",
});
const testFiles = (await readdir(outputDirectory))
  .filter((file) => file.endsWith(".js"))
  .sort()
  .map((file) => resolve(outputDirectory, file));
const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...testFiles], { stdio: "inherit" });
await rm(outputDirectory, { recursive: true, force: true });
process.exit(result.status ?? 1);
