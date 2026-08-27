# Database & Prisma

FlowMind's API (`apps/api`) uses [Prisma](https://www.prisma.io/) (v6) with PostgreSQL.

## Local setup

1. Copy env files (from repo root):
   ```bash
   cp .env.example .env
   cp apps/api/.env.example apps/api/.env
   ```
2. Start Postgres:
   ```bash
   docker compose up -d postgres
   ```

   > Note: `docker-compose.yml` maps the container's Postgres to host port `5433`
   > (`POSTGRES_PORT` in `.env`), not `5432`. This avoids conflicts with a locally
   > installed Postgres service, which is common on developer machines. Adjust
   > `DATABASE_URL` in `apps/api/.env` if you change `POSTGRES_PORT`.
3. From `apps/api`, generate the client and apply migrations:
   ```bash
   pnpm prisma:generate
   pnpm prisma:migrate
   ```

## Configuration

- `DATABASE_URL` (in `apps/api/.env`) is the only required connection variable, e.g.:
  ```
  postgresql://flowmind:flowmind@localhost:5433/flowmind
  ```
- Never commit real credentials; `.env` is gitignored.

## Schema

Schema lives at `apps/api/prisma/schema.prisma`. It defines the core domain
entities (User, Organization, Membership, Role, Permission, Document,
DocumentChunk, Workflow, WorkflowNode, WorkflowRun, WorkflowExecution, Task,
Approval, AIConversation, AIMessage, AuditLog) and their relationships. All
organization-owned entities carry an `organizationId` foreign key so
tenant-scoped queries and authorization (a later phase) can be added cleanly.

`DocumentChunk` has a pgvector `embedding` column (Phase 7) — see
[docs/vector-search.md](./vector-search.md).

### Document upload (Phase 5)

`Document` carries upload metadata: `organizationId`, `uploadedById`,
`originalFilename`, `mimeType`, `fileSize`, `storageKey` (internal, never
returned by the API), and `status` (`UPLOADED` → `PROCESSING` → `READY` /
`FAILED`). Processing metadata (Phase 6): `processingStartedAt`,
`processedAt`, `processingError`, `processingAttempts`. `DocumentChunk` gained
a pgvector `embedding` column and `embeddingModel` tag in Phase 7 — see
[docs/vector-search.md](./vector-search.md) for embeddings, pgvector, and
semantic search.

File bytes live outside Postgres, behind the `FileStorage` interface
(`src/storage/file-storage.interface.ts`): `upload`/`get`/`delete` keyed by an
opaque storage key. `LocalFileStorage` is the only implementation — it writes
under `apps/api/storage/<organizationId>/<documentId>/content<ext>`
(gitignored, outside `src/`). Swapping in S3 or another provider later means
adding a new `FileStorage` implementation and rebinding it in
`StorageModule`; neither `DocumentsService` nor the processing pipeline touch
the filesystem directly.

Supported types: PDF, DOCX, TXT — validated by extension, declared MIME type,
and file-signature bytes together (`src/documents/supported-file-type.ts`),
not by filename alone. Size is capped by `MAX_FILE_SIZE_MB` (`.env`).

Upload flow: validate → store file → create the `Document` row → enqueue a
processing job. If the DB insert fails after the file was written, the file
is deleted so no orphan is left behind; if storage fails, no `Document` row
is created.

Every read/list/delete query filters by `organizationId` **and**
`documentId` together (never `documentId` alone), enforced through the same
`OrganizationMembershipGuard` + `PermissionsGuard` chain used elsewhere, with
`document:read` / `document:create` / `document:delete` permission keys.

### Asynchronous document processing (Phase 6)

Upload stays fast: the HTTP request only validates, stores the file, writes
the `Document` row, and enqueues a job — it never extracts or chunks text
itself.

**Queue/worker.** `src/processing/` holds a small BullMQ queue on top of the
existing Redis instance. `ProcessingQueueService` (in `ProcessingQueueModule`,
imported by `DocumentsModule`) is the producer: it enqueues
`{ documentId, organizationId }` only — the database and file storage stay
the source of truth, nothing document-shaped goes through Redis.
`DocumentProcessingWorkerService` (in `ProcessingModule`) is the consumer: a
BullMQ `Worker` bound to `DocumentProcessorService.processDocument`. It runs
in its own process, started by `src/worker.ts`
(`pnpm worker:dev` / `pnpm start:worker`), never inside the HTTP API process.
Docker Compose runs it as a `worker` service reusing the API's Dockerfile
with `command: pnpm worker:dev`.

**Pipeline.** `DocumentProcessorService.processDocument`:
1. Loads the `Document` scoped to **both** `documentId` and `organizationId`
   (never `documentId` alone) — a tampered or mismatched job payload can
   never touch another tenant's document. Not found or already `READY` →
   no-op (idempotent retries).
2. Sets `status = PROCESSING`, `processingStartedAt`, increments
   `processingAttempts`.
3. Reads the file via `FileStorage.get(storageKey)`.
4. Extracts text via `ExtractorFactory` (`src/processing/extractors/`):
   `PdfExtractor` (`pdf-parse`), `DocxExtractor` (`mammoth`), `TxtExtractor`
   (UTF-8 decode), selected by the document's already-validated `mimeType`.
5. Cleans the text (`text-cleaner.ts`): normalizes line endings, collapses
   excess whitespace/blank lines, trims — deterministic, never rewrites
   content.
6. Chunks the text (`text-chunker.ts`): deterministic, order-preserving,
   character-based chunking with configurable size/overlap
   (`DOCUMENT_CHUNK_SIZE`, `DOCUMENT_CHUNK_OVERLAP` in `.env`).
7. In one `$transaction`: deletes any `DocumentChunk`s from a prior attempt,
   inserts the new ones, sets `status = READY` + `processedAt` — a retry
   never leaves duplicate or mixed chunk sets.

**Failure handling.** Errors are split into two kinds:
- *Permanent* (`PermanentProcessingError`): unsupported mime type, corrupt/
  unreadable file, or no extractable text. Sets `status = FAILED` with a
  safe `processingError` message and does **not** retry — retrying a corrupt
  file wastes attempts.
- *Transient* (storage/DB errors): sets `status = FAILED` with a generic
  message, then rethrows so BullMQ retries (`attempts` = 
  `DOCUMENT_PROCESSING_MAX_ATTEMPTS`, exponential backoff). A retried job
  re-reads the (now `FAILED`) document and reprocesses it from scratch.

`processingError` is always a short code (`NO_EXTRACTABLE_TEXT`,
`STORAGE_READ_FAILED`, `UNSUPPORTED_MIME_TYPE`, `PROCESSING_FAILED`, or a
wrapped extractor message) — never a raw stack trace or internal path.

**Local development:**
```bash
docker compose up -d postgres redis   # or the full stack
pnpm --filter api prisma:migrate
pnpm --filter api dev                 # API (enqueues jobs)
pnpm --filter api worker:dev          # worker (consumes jobs), separate terminal
```

## Prisma Client access in NestJS

`src/prisma/prisma.service.ts` wraps `PrismaClient` as an injectable, global
Nest provider (`PrismaModule`), connecting on module init and disconnecting on
module destroy. Inject `PrismaService` wherever database access is needed; do
not instantiate `PrismaClient` directly.

## Commands (run from `apps/api`)

| Command                  | Purpose                                      |
| ------------------------- | --------------------------------------------- |
| `pnpm prisma:generate`    | Regenerate the Prisma Client                  |
| `pnpm prisma:migrate`     | Create/apply a migration in development       |
| `pnpm prisma:deploy`      | Apply existing migrations (CI/production)     |
| `pnpm prisma:studio`      | Open Prisma Studio                            |
| `pnpm prisma:seed`        | Run the minimal dev seed (`prisma/seed.ts`)   |

## Seed data

`prisma/seed.ts` creates a single baseline `Role` named `owner`. No
organizations, users, or documents are seeded.

## Migrations

The initial migration (`prisma/migrations/20260812142954_init`) creates all
tables, enums, indexes, and constraints defined in the schema.
`20260812144258_add_auth_fields` adds password/refresh-token support, and
`20260824120000_add_document_upload_fields` adds the upload metadata columns
on `Document`, `20260824130000_add_document_processing_fields` adds
processing-status metadata, and `20260827090000_add_pgvector_embeddings`
enables `pgvector` and adds the `embedding`/`embeddingModel` columns on
`DocumentChunk` (see [docs/vector-search.md](./vector-search.md) for the
Prisma+pgvector caveat around re-running `prisma migrate dev`).
