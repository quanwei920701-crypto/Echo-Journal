import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (path.replaceAll("\\", "/").replace(/^\.\//, "") === "src/i18n") continue;
      files.push(...await sourceFiles(path));
    } else if (entry.name.endsWith(".ts")) files.push(path);
  }
  return files;
}

const failures = [];
for (const file of [...await sourceFiles("src"), "styles.css"]) {
  const lines = (await readFile(file, "utf8")).split(/\r?\n/);
  lines.forEach((line, index) => {
    if (/\p{Script=Han}/u.test(line)) failures.push(`${file}:${index + 1}`);
  });
}
if (failures.length > 0) {
  console.error(`User-facing Chinese text found outside src/i18n:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("i18n source coverage check passed");
