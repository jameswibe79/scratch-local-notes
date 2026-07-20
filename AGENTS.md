# Repository Agent Workflow

Read this file before changing or deploying the project. Inspect the current
Git working tree and the relevant source files first, and preserve unrelated
user changes.

## Product constraints

- This is a local-first notes app. Note content must remain in each user's
  browser unless the user explicitly requests server-side storage or sharing.
- Preserve existing notes, localStorage migrations, writer locking, backup and
  restore behavior, and the privacy mask when changing persistence.
- Keep the interface usable in both Simplified Chinese and English.

## Hosting and deployment

- Cloudflare Workers is the default production hosting target.
- Worker name: `scratch-local-notes`.
- Canonical production URL: `https://scratch.venerableananda.com`.
- Treat `wrangler.jsonc` and the Cloudflare scripts in `package.json` as the
  source of truth for deployment. Use the project-local Wrangler dependency;
  do not depend on a global installation.
- When the user asks to deploy, publish, or put the app online without naming a
  platform, deploy this Worker to Cloudflare.
- Do not publish through OpenAI Sites, change Sites access, or return a
  `*.chatgpt.site` URL unless the user explicitly asks for Sites hosting.
- Keep `.openai/hosting.json` and the Sites build integration when the existing
  build requires them; their presence does not make Sites the deployment
  target.
- Do not change the Worker name, custom domain, routes, compatibility settings,
  or Cloudflare account without explicit user direction.
- Never commit credentials, API tokens, `.env*`, or `.wrangler/` state.

## Working and verification flow

1. Run `git status --short` and inspect the relevant files before editing.
2. Make focused changes without overwriting unrelated work.
3. Run `npm run lint`.
4. Run `npm test` (this includes the production build).
5. For UI changes, complete browser QA at desktop width and at least `390x844`
   and `320x568`.
6. Before a production deployment, run `npx wrangler whoami` and
   `npm run deploy:cloudflare:dry-run`.
7. Deploy with `npm run deploy:cloudflare`.
8. Verify `https://scratch.venerableananda.com` after deployment. Confirm a
   successful HTTP response and, for UI changes, check the live page for
   runtime or console errors.
9. Report the canonical production URL, verification results, and any relevant
   warning or limitation to the user.

Do not deploy when lint, tests, build, dry-run, or required UI checks fail. A
request to plan, review, or diagnose does not authorize a deployment.

## Mobile acceptance

For mobile-facing changes, verify all of the following:

- no horizontal overflow, clipped controls, or safe-area collisions;
- primary touch targets are at least 44px;
- editable text is at least 16px to avoid iOS input zoom;
- the notes drawer remains usable and scrollable with many notes;
- switching notes does not force editor focus or summon the keyboard;
- creating a new note still focuses the editor;
- note creation, editing, ordering, pinning, copying, deleting, undo, backup,
  restore, and local persistence continue to work.

If browser QA cannot be performed, state that explicitly. Do not claim mobile
verification based only on a successful build or unit tests.

## Documentation

- Update this file when the durable agent workflow or production target
  changes.
- Update `README.md` when user-facing setup, commands, architecture, or hosting
  assumptions change.
- If starter documentation conflicts with this file, `wrangler.jsonc`, or the
  current `package.json` scripts, follow the repository-specific sources.
