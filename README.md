<div align="center">

# FlowMind AI

**An AI-native workflow automation platform for teams.**

Multi-tenant workspaces, document RAG, an agentic chat assistant, a workflow engine with human approvals, real-time notifications, and full observability.

![Next.js](https://img.shields.io/badge/Next.js-000?logo=nextdotjs&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-E0234E?logo=nestjs&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL%20%2B%20pgvector-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?logo=redis&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-2D3748?logo=prisma&logoColor=white)
![Turborepo](https://img.shields.io/badge/Turborepo-EF4444?logo=turborepo&logoColor=white)
![Prometheus](https://img.shields.io/badge/Prometheus-E6522C?logo=prometheus&logoColor=white)
![Grafana](https://img.shields.io/badge/Grafana-F46800?logo=grafana&logoColor=white)

</div>

---

## Table of contents

- [Features](#features)
- [System architecture](#system-architecture)
- [Backend map](#backend-map)
- [Request flows](#request-flows)
- [Data model](#data-model)
- [API surface](#api-surface)
- [Getting started](#getting-started)
- [Health and monitoring](#health-and-monitoring)
- [Validation](#validation)
- [Project structure](#project-structure)
- [Documentation](#documentation)

## Features

| Area | What it does |
| --- | --- |
| **Auth and multi-tenancy** | JWT access + rotating refresh tokens, organizations, memberships, role-based permissions |
| **Documents and RAG** | Upload, chunk, embed and vector-search documents with pgvector; cited answers |
| **AI chat agent** | Conversational assistant with tool calls and source attribution, pluggable LLM providers |
| **Workflow engine** | Versioned workflow definitions, queued executions, per-step run tracking |
| **Approvals** | Human-in-the-loop approval requests that pause and resume workflows |
| **Notifications and realtime** | Persistent notifications pushed live over WebSockets |
| **Observability** | Structured JSON logs, correlation ids, Prometheus metrics, provisioned Grafana dashboard |

## System architecture

```mermaid
flowchart LR
    user([User]) --> web

    subgraph Client
        web["apps/web<br/>Next.js + Tailwind"]
    end

    subgraph Backend
        api["apps/api<br/>NestJS HTTP + WebSocket"]
        worker["API worker<br/>BullMQ consumers"]
        ai["apps/ai<br/>FastAPI service"]
    end

    subgraph Data
        pg[("PostgreSQL<br/>+ pgvector")]
        redis[("Redis<br/>queues + pub/sub")]
        storage[("File storage")]
    end

    llm{{"LLM provider<br/>OpenAI / fake"}}

    subgraph Monitoring
        prom["Prometheus"]
        graf["Grafana"]
    end

    web -- REST --> api
    web <-. WebSocket .-> api
    api --> pg
    api --> redis
    api --> storage
    api --> llm
    redis --> worker
    worker --> pg
    worker --> storage
    worker --> llm
    api --> ai

    prom -. scrape /metrics .-> api
    prom -. scrape /metrics .-> worker
    prom -. scrape /metrics .-> ai
    graf --> prom
```

## Backend map

The NestJS app (`apps/api`) runs as two processes from one codebase: the **HTTP/WebSocket server** (`main.ts` → `AppModule`) and the **background worker** (`worker.ts` → `WorkerModule`).

```mermaid
flowchart TB
    subgraph HTTP["AppModule (main.ts)"]
        auth[auth]
        orgs[organizations]
        docs[documents]
        chat[chat]
        agent[agent]
        wf[workflows]
        appr[approvals]
        notif[notifications]
        rt[realtime<br/>WebSocket gateway]
        health[health]
    end

    subgraph Worker["WorkerModule (worker.ts)"]
        proc[processing<br/>document-processing queue]
        wfexec[workflow executor<br/>workflow-execution queue]
    end

    subgraph Shared["Shared infrastructure"]
        prisma[prisma]
        llm[llm]
        emb[embeddings]
        vec[vector]
        store[storage]
        metrics[metrics]
        common[common<br/>permissions · filters · logging]
    end

    auth --> prisma
    orgs --> prisma
    docs --> store
    docs -- enqueue --> proc
    proc --> emb --> llm
    proc --> vec
    chat --> agent
    agent --> llm
    agent --> vec
    wf -- enqueue --> wfexec
    wfexec --> appr
    appr --> notif
    notif --> rt
    health --> prisma
    vec --> prisma
```

| Module | Responsibility |
| --- | --- |
| `auth` | Sign-up, login, JWT issuing, refresh-token rotation |
| `organizations` | Tenants, memberships, roles, permission checks |
| `documents` / `storage` | Upload and store files, track processing status |
| `processing` | Worker job: parse → chunk → embed → index |
| `embeddings` / `vector` | Embedding generation and pgvector similarity search |
| `llm` | Provider abstraction (`OpenAILlmProvider`, `FakeLlmProvider` for tests) |
| `chat` / `agent` | Conversations, messages, RAG retrieval, tool calling |
| `workflows` | Definitions, executions, step runs, execution engine |
| `approvals` | Approval requests that gate workflow steps |
| `notifications` / `realtime` | Persisted notifications + live WebSocket delivery |
| `health` / `metrics` | `/health`, `/ready` (Postgres + Redis), Prometheus `/metrics` |
| `common` | Permission guards, exception filters, structured logging |

## Request flows

### Document ingestion (RAG)

```mermaid
sequenceDiagram
    autonumber
    participant W as Web
    participant A as API
    participant S as Storage
    participant Q as Redis (BullMQ)
    participant K as Worker
    participant L as LLM / Embeddings
    participant D as Postgres + pgvector

    W->>A: POST /organizations/:id/documents
    A->>S: Save file
    A->>D: Document (status: PENDING)
    A->>Q: Enqueue document-processing
    A-->>W: 201 Created
    Q->>K: Job
    K->>S: Read file
    K->>K: Extract text + chunk
    K->>L: Embed chunks
    K->>D: DocumentChunk + vectors, status READY
```

### Chat with the agent

```mermaid
sequenceDiagram
    autonumber
    participant W as Web
    participant A as API (chat/agent)
    participant V as Vector search
    participant L as LLM

    W->>A: Send message
    A->>V: Similarity search on org chunks
    V-->>A: Top-k chunks
    A->>L: Prompt + context + tools
    L-->>A: Answer / tool calls
    A->>A: Persist AIMessage (sources, toolCalls)
    A-->>W: Reply with citations
```

### Workflow execution with approval

```mermaid
sequenceDiagram
    autonumber
    participant W as Web
    participant A as API
    participant Q as Redis
    participant K as Worker
    participant R as Realtime

    W->>A: POST /workflows/:id/execute
    A->>Q: Enqueue workflow-execution
    Q->>K: Run steps
    K->>K: WorkflowStepRun per step
    K->>A: Approval step → ApprovalRequest (PENDING)
    A->>R: Notification
    R-->>W: Live push
    W->>A: Approve / reject
    A->>Q: Resume execution
    Q->>K: Continue remaining steps
```

## Data model

```mermaid
erDiagram
    User ||--o{ Membership : has
    User ||--o{ RefreshToken : owns
    Organization ||--o{ Membership : has
    Role ||--o{ Membership : grants
    Role }o--o{ Permission : includes
    Organization ||--o{ Document : stores
    Document ||--o{ DocumentChunk : "split into"
    Organization ||--o{ Workflow : defines
    Workflow ||--o{ WorkflowDefinition : versions
    WorkflowDefinition ||--o{ WorkflowExecution : runs
    WorkflowExecution ||--o{ WorkflowStepRun : contains
    WorkflowExecution ||--o{ ApprovalRequest : "may wait on"
    Organization ||--o{ AIConversation : has
    AIConversation ||--o{ AIMessage : contains
    User ||--o{ Notification : receives
    Organization ||--o{ AuditLog : records
```

Full schema: [apps/api/prisma/schema.prisma](apps/api/prisma/schema.prisma).

## API surface

All tenant resources are scoped under an organization and protected by JWT + permission guards.

| Base route | Purpose |
| --- | --- |
| `/auth` | Register, login, refresh, logout |
| `/organizations` | Create/list organizations, memberships |
| `/organizations/:organizationId/documents` | Upload, list, delete, search |
| `/organizations/:organizationId/...` | Chat conversations and messages |
| `/organizations/:organizationId/workflows` | Definitions, executions, step runs |
| `/organizations/:organizationId/approvals` | List and decide approval requests |
| `/organizations/:organizationId/notifications` | List, mark read |
| `/health`, `/ready`, `/metrics` | Liveness, readiness, Prometheus |

## Getting started

### Prerequisites

- Node.js >= 20, pnpm >= 9
- Python >= 3.12
- Docker + Docker Compose

### 1. Install and configure

```bash
pnpm install

cp .env.example .env
cp apps/web/.env.example apps/web/.env
cp apps/api/.env.example apps/api/.env
cp apps/ai/.env.example apps/ai/.env
```

### 2. Start infrastructure and migrate

```bash
docker compose up -d postgres redis

cd apps/api
pnpm prisma:generate
pnpm prisma:migrate
```

See [docs/database.md](docs/database.md) for the local Postgres port mapping.

### 3. Run the apps

```bash
pnpm --filter web dev    # http://localhost:3000
pnpm --filter api dev    # http://localhost:4000

cd apps/ai               # http://localhost:8000
python -m venv .venv && source .venv/bin/activate   # .venv\Scripts\activate on Windows
pip install -r requirements-dev.txt
uvicorn app.main:app --reload
```

Or run everything in containers:

```bash
docker compose up --build
```

## Health and monitoring

| Service | Port | Endpoints |
| --- | --- | --- |
| Web | 3000 | `GET /api/health` |
| API | 4000 | `/health`, `/ready`, `/metrics` |
| Worker | 9464 | `/health`, `/ready`, `/metrics` |
| AI | 8000 | `/health`, `/ready`, `/metrics` |
| Prometheus | 9090 | `/targets` |
| Grafana | 3001 | login from `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` |

```bash
docker compose up -d postgres redis api worker ai prometheus grafana
```

Details and troubleshooting: [docs/observability.md](docs/observability.md).

## Validation

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build

cd apps/ai && ruff check . && pytest
```

## Project structure

```
.
├── apps/
│   ├── web/                 # Next.js frontend
│   ├── api/                 # NestJS API + worker
│   │   ├── prisma/          # Schema and migrations
│   │   ├── src/             # Feature modules (see Backend map)
│   │   └── test/            # e2e specs
│   └── ai/                  # FastAPI AI service
├── docs/                    # Feature documentation
├── infrastructure/
│   └── monitoring/          # Prometheus + Grafana provisioning
├── docker-compose.yml
├── turbo.json
└── pnpm-workspace.yaml
```

## Documentation

| Topic | Doc |
| --- | --- |
| Authentication | [docs/authentication.md](docs/authentication.md) |
| Database | [docs/database.md](docs/database.md) |
| Vector search | [docs/vector-search.md](docs/vector-search.md) |
| RAG | [docs/rag.md](docs/rag.md) |
| Workflows | [docs/workflows.md](docs/workflows.md) |
| Approvals | [docs/approvals.md](docs/approvals.md) |
| Notifications | [docs/notifications.md](docs/notifications.md) |
| Realtime | [docs/realtime.md](docs/realtime.md) |
| Observability | [docs/observability.md](docs/observability.md) |
