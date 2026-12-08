# Contributing to Echo-Journal

Thank you for your interest in improving **Echo-Journal**!

## Development Setup

Requirements:
- Node.js 22+
- npm

```sh
git clone https://github.com/quanwei920701-crypto/Echo-Journal.git
cd Echo-Journal
npm ci
```

## Verification Before Opening a Pull Request

Run the full verification suite locally before submitting changes:

```sh
npm run verify
npm run package
npm run check:release
```

This runs:
- TypeScript type checking (`npm run typecheck`)
- ESLint including `eslint-plugin-obsidianmd` (`npm run lint`)
- Bilingual i18n coverage checks (`npm run check:i18n`)
- Unit & regression tests (`npm test`)
- Production bundle & release integrity checks (`npm run build`, `npm run package`, `npm run check:release`)

## Guidelines

- **Markdown-first & non-destructive**: Never modify or delete user notes outside the journal entry explicitly being saved, and keep read-only historical diary links strictly read-only.
- **Mobile compatibility**: Keep `isDesktopOnly: false` and test narrow/touch layouts when modifying views or `styles.css`.
- **Bilingual UI**: Keep all user-facing copy inside `src/i18n/en.ts` and `src/i18n/zh-cn.ts` with exact key parity. Do not put Chinese characters directly in `src/` (outside `src/i18n/`) or `styles.css`.
- **Obsidian API compatibility**: Respect `minAppVersion` in `manifest.json`; guard newer APIs (such as `1.13.0+` declarative settings methods) with `requireApiVersion(...)`.

## Reporting Issues

Please include:
- Obsidian version and platform (Desktop / iOS / Android)
- Echo-Journal version
- Steps to reproduce and expected vs. actual behavior
