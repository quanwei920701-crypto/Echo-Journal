# Privacy Notice

[简体中文](PRIVACY.zh-CN.md)

This notice describes **Echo-Journal** (v1.0.1).

## Local Data Access

- **Managed journal folder**: Echo-Journal reads Markdown files inside the journal folder you select during setup. It creates journal drafts, updates structured Echo-Journal frontmatter when you save, and writes user-requested CSV/JSON exports or saved review notes inside your Vault. It also reads Obsidian's local metadata cache for tags and links used by explainable echoes.
- **Optional historical diary folder (copy-import or read-only link)**: Whether you copy-import existing dated Markdown diaries into Echo-Journal or attach an external folder in read-only mode for echoes only, Echo-Journal reads multi-format dated notes from the source folder strictly without modifying, renaming, moving, or deleting any original files.
- **Plugin settings & local cache**: Settings are stored locally by Obsidian in `.obsidian/plugins/echo-journal/data.json`, including your folder paths, display options, mood appearance, habit definitions, feature switches, and optional user-configured AI provider settings (including your API key if entered). Optional AI summaries and cached reflections are stored locally in `.obsidian/plugins/echo-journal/ai-memory-cache.json`. Echo-Journal does not create or write hidden `.echoed-days/` files in the Vault root (if upgrading from an older version with a missing `data.json`, any existing legacy `.echoed-days/` file is read-only fallback only).
- **Record-only habit check-ins**: When you backfill a habit check-in for a day without a journal, Echo-Journal creates a `record-only` Markdown file in your configured journal folder containing only structured habit results. It is excluded from journal counts, Home summaries, mood reports, and echoes.
- **Data health & diagnostics**: Runs only when you explicitly click **Run data check**. It is local and read-only and never edits, repairs, moves, merges, or deletes files. Exporting a redacted diagnostic JSON requires separate confirmation and excludes journal text, summaries, Vault/user names, file paths, real journal dates, moods, habit names, tags, link text, and API keys.

## Network Requests & Optional AI

- **Offline by default**: With AI features disabled (the default), Echo-Journal makes **zero** network requests. There are no user accounts, telemetry, analytics, advertisements, remote fonts, CDNs, or author-operated cloud servers.
- **Optional user-configured AI (BYOK)**: Only when you explicitly enable **AI features**, configure a model provider, and leave a specific AI feature toggle on (**AI semantic echoes**, **AI mood reflections**, or **AI habit reflections**), Echo-Journal sends compact journal excerpts or habit summaries directly from your device to **your configured provider endpoint** via Obsidian's `requestUrl`.
  - AI requests occur only for enabled features when triggered (saving an entry, fetching uncached echoes, running pre-organization, or clicking **Generate** on mood/habit reflections).
  - Original Markdown journal files are never modified by AI.
  - Choosing **Ollama** sends requests only to your own local machine (`localhost`) for 100% offline AI operation.
  - Turning off an AI feature toggle immediately stops AI requests for that feature without deleting your local cache.
- **Third-party sync**: If you use Obsidian Sync, iCloud, or another sync service for your Vault, data handling for sync is governed by that service, not by Echo-Journal.
