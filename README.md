# FlowMind AI

Production-quality SaaS platform, built incrementally. This is the **Phase 1 foundation**.

## Architecture

- `apps/web` — Next.js (App Router) + TypeScript + Tailwind CSS
- `apps/api` — NestJS + TypeScript
- `apps/ai` — FastAPI (Python)
- PostgreSQL
- Redis
- pnpm workspaces + Turborepo

## Prerequisites

- Node.js >= 20
- pnpm >= 9
- Python >= 3.12
- Docker + Docker Compose

## Getting started

### 1. Install JS dependencies

```bash
pnpm install
```

### 2. Set up environment variables

```bash
cp .env.example .env
cp apps/web/.env.example apps/web/.env
cp apps/api/.env.example apps/api/.env
cp apps/ai/.env.example apps/ai/.env
```

### 3. Start infrastructure (Postgres + Redis) via Docker Compose

```bash
docker compose up -d postgres redis
```

### 4. Set up the database (Prisma)

```bash
cd apps/api
pnpm prisma:generate
pnpm prisma:migrate
```

See [docs/database.md](docs/database.md) for details, including the local
Postgres port mapping.

### 5. Run apps locally

```bash
# Web (http://localhost:3000)
pnpm --filter web dev

# API (http://localhost:4000)
pnpm --filter api dev

# AI service (http://localhost:8000)
cd apps/ai
python -m venv .venv && source .venv/bin/activate  # or .venv\Scripts\activate on Windows
pip install -r requirements-dev.txt
uvicorn app.main:app --reload
```

Alternatively, run everything (web, api, ai, postgres, redis) via Docker Compose:

```bash
docker compose up --build
```

## Health checks

- Web: `GET /api/health`
- API: `GET /health`
- AI: `GET /health`

## Validation

```bash
# JS/TS apps
pnpm lint
pnpm typecheck
pnpm test
pnpm build

# AI service
cd apps/ai
ruff check .
pytest
```

## Project structure

```
.
├── apps/
│   ├── web/   # Next.js frontend
│   ├── api/   # NestJS backend
│   └── ai/    # FastAPI AI service
├── docker-compose.yml
├── turbo.json
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

## Scope

This repository is being built incrementally, phase by phase. Phase 1 covers only the
monorepo foundation, base app scaffolding, infrastructure, and configuration — no
authentication, business logic, or AI features yet.
