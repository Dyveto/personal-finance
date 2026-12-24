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
