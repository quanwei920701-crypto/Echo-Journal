import { copyFile, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

const output = resolve("dist", "echo-journal");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of ["main.js", "manifest.json", "styles.css", "versions.json"]) {
  await copyFile(resolve(file), resolve(output, file));
}
console.log(`Packaged ${output}`);
