---
description: "Refine raw user prompts into scoped multi-agent task briefs, manage real Git worktree parallelism, and standardize handoffs."
---

# ORCHESTRATOR & PROMPT REFINER WORKFLOW

Read and follow:

`.agents/skills/00-orchestrator-refiner/SKILL.md`

Steps:

1. Read `.agents-team/CONTEXT.md` and `.agents-team/BOARD.md`.
2. Split the raw request by responsibility (`01-db-agent`, `02-backend-agent`, `03-frontend-agent`, `04-qa-verifier-agent`, `05-security-agent`).
3. Produce a **Task Brief** per agent with:
   - `allowed_files` and `forbidden_files`
   - `mode` (`sequential` vs. `parallel` via **Git worktree**)
   - `gate` level (`fast` vs. `full`)
   - measurable acceptance criteria
4. Never simulate parallel agents in the same console touching overlapping files.
5. Collect each agent's handoff in `.agents-team/HANDOFFS/<YYYY-MM-DD>-<slug>.md` and keep `.agents-team/BOARD.md` concise.
6. Close the batch on `develop` with `04-qa-verifier-agent` running `gate: full`.

## LOCAL EXECUTION (WINDOWS / POWERSHELL)

Execute scoped handoffs locally via `scripts/orchestrate.mjs`:

```powershell
# Run a single handoff
npm run orchestrate -- 2026-12-24-mi-tarea.md

# Run all pending handoffs (parallel tasks spawn isolated worktrees in ../pfs-worktrees/<id>)
npm run orchestrate -- --all

# Remove temporary parallel worktrees after finishing
npm run orchestrate -- 2026-12-24-mi-tarea.md --cleanup

# Preview parsed scope/gate without invoking Gemini
npm run orchestrate -- 2026-12-24-mi-tarea.md --dry-run
```

### Provider Selection (Free Options)

- **Gemini CLI (default — free with Google account):** Install `@google/gemini-cli` and sign in once with your Google account; `npm run orchestrate -- --provider cli <handoff>` uses it automatically.
- **Gemini API fallback (Google AI Studio free tier):** Set `GEMINI_API_KEY` in PowerShell before running:

```powershell
$env:GEMINI_API_KEY = "tu-api-key-de-google-ai-studio"
npm run orchestrate -- --provider api 2026-12-24-mi-tarea.md
```

Each run validates `git diff --name-only` against `allowed_files` / `forbidden_files`, executes the configured gate (`fast` or `full`), writes `.agents-team/HANDOFFS/<id>.result.md`, and updates `.agents-team/BOARD.md`.
