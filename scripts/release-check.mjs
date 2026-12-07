import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const versions = JSON.parse(await readFile("versions.json", "utf8"));
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const expectedFiles = ["main.js", "manifest.json", "styles.css", "versions.json"];
const packaged = (await readdir(resolve("dist", "echo-journal"))).sort();
const failures = [];
if (manifest.id !== "echo-journal") failures.push("manifest id changed");
if (manifest.name !== "Echo-Journal") failures.push("manifest name changed");
if (manifest.author !== "Fishstory") failures.push("manifest author changed");
if (manifest.version !== packageJson.version) failures.push("package and manifest versions differ");
if (versions[manifest.version] !== manifest.minAppVersion) failures.push("versions.json does not map the current version to minAppVersion");
if (manifest.isDesktopOnly !== false) failures.push("plugin must remain mobile-capable");
if (JSON.stringify(packaged) !== JSON.stringify(expectedFiles.sort())) failures.push(`unexpected package contents: ${packaged.join(", ")}`);
const main = await readFile(resolve("dist", "echo-journal", "main.js"), "utf8");
if (/from\s*["']node:|require\(["']node:/.test(main)) failures.push("bundle imports a Node.js built-in");
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`Release check passed: ${manifest.name} ${manifest.version}; files=${packaged.join(",")}`);
