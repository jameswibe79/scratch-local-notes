# Scratch Local Notes

A small, privacy-focused notes app that keeps note content in the current browser. It is designed for quick drafts and temporary text without requiring an account or sending notes to an application database.

Live site: https://scratch.venerableananda.com

## Features

- Local-first persistence with `localStorage`
- Multiple notes with pinning and manual ordering
- Simplified Chinese and English interface
- Copy, delete with short-lived undo, JSON backup, and restore
- Single-writer protection to reduce accidental overwrites across tabs
- Automatic privacy mask after five minutes of inactivity
- Responsive desktop and mobile layouts
- Print styling that follows the editor typography

## Privacy model

Note content is read from and written to browser storage by client-side code in `app/page.tsx`. The editor does not use `fetch`, XMLHttpRequest, or WebSocket to upload notes. The production Worker serves the application and static assets, but the app does not define a server-side notes store.

This is a storage boundary, not encryption. Notes remain accessible to scripts running under the same origin, browser extensions with sufficient access, anyone using the same unlocked browser profile, and local backup files exported by the user. Clearing site data removes notes unless they were backed up first.

## Requirements

- Node.js 22.13 or newer
- npm

## Development

```bash
npm ci
npm run dev
```

Open the local URL printed by vinext.

## Quality checks

```bash
npm run lint
npm test
```

`npm test` creates a production build and runs the Node test suite.

## Architecture

```mermaid
flowchart TB
  subgraph Browser[User browser]
    UI[React notes interface]
    Store[(localStorage)]
    Backup[JSON backup file]
    UI <--> Store
    UI --> Backup
    Backup --> UI
  end

  subgraph Cloudflare[Cloudflare Worker]
    Worker[vinext application server]
    Assets[Static assets]
    Worker --> Assets
  end

  Browser -->|HTML, JavaScript, and assets only| Cloudflare
```

The repository includes empty Drizzle/D1 scaffolding and an example under `examples/d1/`, but the notes application does not bind or use D1 in production.

## Cloudflare deployment

The Worker configuration is in `wrangler.jsonc`. Before deploying to your own Cloudflare account, review and replace the Worker name and custom-domain route.

```bash
npx wrangler whoami
npm run deploy:cloudflare:dry-run
npm run deploy:cloudflare
```

Running these commands can create or update Cloudflare resources. A local build or test does not deploy anything.

The `.openai/hosting.json` file and related build integration are retained from the vinext starter for compatibility; Cloudflare Workers is the project's production target.

## Project structure

- `app/`: interface, persistence, privacy, localization, and metadata
- `worker/`: Cloudflare Worker entry point
- `tests/`: production-output and behavior checks
- `public/`: icons and social preview image
- `examples/d1/`: optional server-side storage example, not used by the app

## Security

Please report vulnerabilities privately as described in `SECURITY.md`. Do not include private note content, credentials, or other sensitive data in reports.

## License

MIT © 2026 jameswibe79. See `LICENSE`.
