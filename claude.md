# CLAUDE.md

## Project
FlowMind AI is a production-quality SaaS platform being built incrementally.

## Architecture
- apps/web: Next.js + TypeScript
- apps/api: NestJS + TypeScript
- apps/ai: FastAPI + Python
- PostgreSQL
- Redis
- pnpm + Turborepo

## Engineering rules
- Inspect existing code before modifying it.
- Preserve working code.
- Prefer existing dependencies/configuration.
- Avoid unnecessary packages and abstractions.
- TypeScript strict where practical.
- Avoid any, dead code, duplicated configuration, and hardcoded secrets.
- Never expose secrets.
- Do not paste entire files in responses unless requested.
- Keep responses concise.
- Run relevant validation after changes.
- Fix errors introduced by your changes.
- Do not implement features outside the requested phase.
- Keep responses concise.
- Do not paste entire files.
- Do not inspect node_modules.
- Do not inspect .git.
- Do not inspect build output.
- Do not repeatedly inspect unchanged files.
- Do not install unnecessary packages.
- Do not upgrade unrelated dependencies.
- Reuse existing dependencies where appropriate.
- Do not implement future phases.
- Run focused tests first.
- Run the complete validation suite once the implementation is stable.
## Scope
Only implement the phase explicitly requested by the user.
Stop when that phase is complete and wait for the next instruction.