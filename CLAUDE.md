# Intune Device Status Agent

A read-only terminal chat agent (TypeScript, Node 24) that reports Intune Device Status via Microsoft Graph v1.0 and Azure OpenAI. Conference demo for WPNinja India: keep the code simple and readable on a slide.

- Run: `npm start` (loads `.env` with `--env-file`; never commit `.env`)
- Test: `npm test` (Vitest, tool logic only, fake Graph, no network)
- Typecheck: `npm run typecheck`
- The agent must stay read-only: tools only call `Graph.get` / `Graph.getAll`. Do not add write tools.
- Use the vocabulary in `GLOSSARY.md` (Device, Primary User, Fleet, Device Status, Stale Device, ...).

## Agent skills

### Issue tracker

Issues are tracked as local markdown files under `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix), recorded as `Status:` lines in issue files. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
