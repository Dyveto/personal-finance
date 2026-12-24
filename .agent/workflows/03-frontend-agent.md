
---
description: "Execute the frontend, dashboard, charts and PWA implementation phase."
---

# FRONTEND AGENT WORKFLOW

Read and follow:

.agents/skills/03-frontend-agent/SKILL.md

Read all project context and previous handoffs.

Confirm DB and BACKEND agents are COMPLETED.

Implement:
- Application layout.
- Navigation.
- Dashboard.
- Accounts interface.
- Credit card interface.
- Transactions interface.
- Forms.
- Recharts visualizations.
- Responsive design.
- PWA configuration.

Consume actual backend exports.

Do not invent APIs.

Update BOARD.md.

## PRE-FINISH CHECKLIST

- Verify Safari/WebKit & iOS safe areas (`viewport-fit=cover`, `env(safe-area-inset-*)`, `dvh`/`svh` instead of `100vh`).
- Verify zero horizontal overflow at `390px` (`min-w-0`, `max-w-full`, `overflow-x-clip`/`overflow-x-hidden`).
- Verify modal scroll bounds, close/reset behavior, and `font-size >= 16px` on mobile inputs.
- Verify loading, empty, and Spanish error fallback states across modified routes and modals.
- Run the appropriate verification tier (quick iteration vs. full pre-PR build) per `.agents/rules/global-architecture.md`.

Finish with an explicit handoff to QA.
