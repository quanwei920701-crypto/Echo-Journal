# Echo-Journal

[简体中文](README.zh-CN.md)

**Echo-Journal** is a private, Markdown-first journaling plugin for Obsidian on desktop and mobile. Every entry lives as standard Markdown right inside your Vault—while Echo-Journal brings together **journaling, mood insights, micro-habits, and meaningful echoes from your past** in one calm workspace.

> **Recommended for the best experience:** Echo-Journal works **100% offline out of the box**, and **connecting your own AI model (or local Ollama)** unlocks **AI Semantic Echoes** with concise **Echo threads**, plus on-demand **AI Mood Reflections** and **AI Habit Reflections**. Every AI feature can be toggled independently, and your original Markdown notes are never modified.

---

## See It in Action

### Write Today. Hear Your Own Voice Echo Back

No need to manually tag every entry. Once you've been writing for a while, **AI Semantic Echoes** (via your own API key or local **Ollama**) can read the emotion and situation behind your words—resurfacing past moments when you felt the same way, complete with a one-line **Echo thread** and direct quote.

![Echo-Journal AI semantic echoes demo](assets/echo-journal-demo-1-echoes-en.gif)

### Continuous Mood Spectrum & 3-State Micro-Habits

Click any mood share to filter your Continuous Mood Spectrum in real time, then inspect *Full*, *Minimal step*, and *Skipped* days across a multi-month contribution matrix—clicking any cell to preview that day's journal context.

![Echo-Journal mood spectrum and habit matrix demo](assets/echo-journal-demo-2-mood-habits-en.gif)

---

## Core Experience

### 1. Daily Writing & Calendar
- **Markdown as the single source of truth**: One journal entry per day with clean YAML frontmatter stored in your chosen Vault folder (flat or organized by year).
- **Desktop & mobile friendly**: Browse months by mood color or icon on desktop, or collapse into a compact week strip on mobile to read recent entries right away.
- **Low-friction writing**: Backfill past dates safely, toggle lightweight daily reflection prompts, or save entries without picking a mood whenever you just want to write.

### 2. Echoes — Let Past Days Answer Back
- **AI Semantic Echoes *(Recommended)***: Go beyond literal keywords without manual tags—capturing emotional and situational resonance across past entries, paired with a one-line **Echo thread** and direct quote.
- **Connected echoes *(Offline)***: Automatically surfaces past days linked by shared tags, wiki-links, recurring topics, or similar moods—with clear reasons explaining why each echo appeared.
- **On this day *(Offline)***: Revisit entries written on the same calendar date across previous years as your archive grows.

### 3. Mood Insights
- **Continuous Mood Spectrum**: Visualize your emotional flow over any timeframe (*Last 7 days*, *Last 30 days*, *This month*, *This year*, or *Custom range*) as an unbroken color gradient.
- **Interactive Breakdown & Local Patterns**: Filter the spectrum across 8 customizable mood categories, spot habit–mood correlations, and review notable mood shifts.
- **AI Mood Reflections *(Recommended)***: Generate a thoughtful summary of your emotional arc, what lifted you, what drained you, and key days worth revisiting—and save any review directly into your Vault as a Markdown note.

### 4. Micro-Habits Built for Real Life
- **3-state check-ins**: Log *Full completion*, *Minimal step* (an effortless fallback for low-energy days), or *Skipped*, optionally paired with a *Daily trigger* cue.
- **Never-Miss-Twice nudges**: Gently offers a one-tap minimal step when a habit was skipped yesterday so one busy day never breaks momentum.
- **Continuous contribution matrix**: Track streaks across months and years, backfill past dates in bulk, jump straight from any cell to that day's entry, and freely archive, restore, or delete habits.
- **AI Habit Reflections *(Recommended)***: Spot consistency rhythms, common slip moments, and small practical adjustments tailored to your recent entries.

---

## Why Connect AI? (Optional, Recommended)

Echo-Journal never requires an account or cloud subscription and runs **100% offline** out of the box. Once you connect your own API key (or local **Ollama**) and write for a while, your journal review shifts from literal search to personal echoes and reflections that truly understand your situation and mood:

| Capability | Offline Built-in | With AI Connected *(Recommended)* |
| :--- | :--- | :--- |
| **Echoes** | On this day + tags, links, mood & local text matching | **Emotional & situational semantic resonance** (no manual tags) + a one-line **Echo thread** & direct quote |
| **Mood** | Continuous Mood Spectrum, Breakdown & local patterns | **Period Mood Reflections** (emotional arc, uplifters, drainers, key dates) saveable as notes |
| **Habits** | 3-state check-ins, contribution matrix & streak nudges | **Habit Reflections** analyzing rhythm, friction points & small tweaks |
| **Privacy** | 100% local, zero network calls | Bring your own key (DeepSeek, Moonshot/Kimi, Qwen, OpenAI, Claude, Gemini, Custom) or **100% local Ollama** |

- **Full control**: Enable or disable **AI Semantic Echoes**, **AI Mood Reflections**, and **AI Habit Reflections** individually in Settings.
- **Fast & non-destructive**: Lightweight summaries are cached locally in the plugin folder for instant repeat opens; your Markdown entries (and any read-only linked diary folders) are never altered.

---

## Bring Your Existing Diaries

Already keep daily notes in Obsidian or another Markdown app? Echo-Journal recognizes multiple date conventions automatically (`YYYY-MM-DD`, `YYYY.MM.DD`, `YYYYMMDD`, Chinese dates, date-prefixed titles, `YYYY/MM/DD` folders, and frontmatter dates) and offers two safe paths during setup or in Settings:

- **Import into Echo-Journal *(Recommended)***: Preview recognized entries and copy them into your Echo-Journal folder so they immediately appear in your Home calendar, Echoes, and Mood stats. Original files stay untouched.
- **Read-only link for Echoes only**: Mount an existing folder strictly in read-only mode so past notes appear in Echoes without copying files or mixing into your Home calendar.

---

## Installation

### Option 1: GitHub Releases *(Recommended)*
1. Download `main.js`, `manifest.json`, and `styles.css` from the [Latest Release](https://github.com/quanwei920701-crypto/Echo-Journal/releases/latest).
2. Create the folder `<Your Vault>/.obsidian/plugins/echo-journal/` and place those files inside.
3. Reload Obsidian and enable **Echo-Journal** in **Settings → Community plugins**.

### Option 2: BRAT
1. Install the **BRAT** plugin in Obsidian.
2. Add `quanwei920701-crypto/Echo-Journal` in BRAT settings, then enable **Echo-Journal** in Community plugins.

### Option 3: Build from Source
```sh
git clone https://github.com/quanwei920701-crypto/Echo-Journal.git
cd Echo-Journal
npm ci
npm run verify
npm run package
```
Copy the files in `dist/echo-journal/` into `<Your Vault>/.obsidian/plugins/echo-journal/`.

> **Upgrading safely:** Replace only `main.js`, `manifest.json`, `styles.css`, and `versions.json`. Keep `data.json` (your settings) and `ai-memory-cache.json` (your local AI cache) intact.

---

## Quick Start

1. **Complete the 5-step setup**: Pick your journal folder, optionally import or link existing diaries, choose file rules, customize moods, and add starter habits.
2. **Connect AI *(Recommended)***: Open **Settings → Echo-Journal → AI features & model connection**, turn on **Enable AI features**, pick a provider preset (or local **Ollama**), test the connection, and choose which AI features you want active.
3. **Write & reflect**: Open **Home**, click **Write entry**, pick a mood and tap your habits, write freely in Obsidian's native editor, and click **Save entry** to receive echoes from your past.
4. **iPhone quick entry *(Optional)***: Create an Apple Shortcut using **URL** `obsidian://echo-journal?action=write-today` → **Open URLs** to jump straight into today's entry from your Home Screen or Action button (no extra URI plugin required).

---

## Data Ownership, Bilingual Support & Diagnostics

- **Bilingual interface**: Switch seamlessly between **English (Echo-Journal)** and **Simplified Chinese (回响日记)**—built-in mood labels and historical mood displays automatically follow your language choice without rewriting your files, while preserving custom mood names.
- **Your data stays yours**: Standard Markdown files, one-click CSV/JSON export, duplicate-date protection, and an on-demand read-only **Data health and diagnostics** center in Settings.
- **Privacy details**: See [PRIVACY.md](PRIVACY.md) for complete local storage and network disclosures.

---

## Development & License

```sh
npm ci
npm run verify
npm run package
npm run check:release
```

Released under the [MIT License](LICENSE). Copyright © 2026 Fishstory.
