# Embeddings & Vector Search (Phase 7)

Extends the Phase 6 processing pipeline with an embedding step and adds
tenant-scoped semantic search over document chunks. This is a retrieval
foundation only — no LLM calls, prompt construction, or RAG (Phase 8).

## Pipeline

```
Upload -> Validation -> Storage -> Extract -> Clean -> Chunk
  -> Generate embeddings -> Store chunks + vectors -> READY
```

Embedding generation runs inside the same async worker job as extraction/
chunking (`DocumentProcessorService`, `src/processing/`) — never in the
upload HTTP request. A document is marked `READY` only if chunking **and**
embedding generation both succeed; if embeddings fail, the document is
`FAILED` with a safe `processingError`, never partially `READY`.

## Embedding architecture

```
EmbeddingService -> EmbeddingProvider -> OpenAI
```

- `EmbeddingProvider` (`src/embeddings/embedding-provider.interface.ts`) is
  the provider-independent contract: `generateEmbeddings(text[]) -> vector[]`,
  plus `model`/`dimensions`. Swapping providers means adding a class and
  selecting it in `EmbeddingsModule` — nothing else changes.
- `OpenAiEmbeddingProvider` is the only implementation, using the official
  `openai` SDK's embeddings endpoint. Configured via `EMBEDDING_PROVIDER`,
  `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `OPENAI_API_KEY` (`.env`).
- `EmbeddingService` is the app-facing API: batches requests
  (`EMBEDDING_BATCH_SIZE`), rejects empty/whitespace chunk text before
  calling the provider, and validates every returned vector's dimension
  against the configured model before it can reach the database.
- `FakeEmbeddingProvider` (`src/embeddings/fake-embedding.provider.ts`) is a
  deterministic, hash-based, no-network stand-in used by every test — real
  unit/e2e tests never call OpenAI. Swapped in via
  `.overrideProvider(EMBEDDING_PROVIDER).useValue(new FakeEmbeddingProvider(1536))`.

**Selected model:** `text-embedding-3-small`, 1536 dimensions. No AI provider
was already configured in the project; OpenAI was chosen as the most
production-appropriate off-the-shelf embeddings API (Anthropic's Messages API
has no embeddings endpoint). `OPENAI_API_KEY` must be set for the API and
worker processes to boot — the client validates its presence eagerly, so this
is a required env var from this phase on, not just for search itself.

## Embedding failure handling

`EmbeddingProviderError` carries a `retryable` flag:

- **Retryable** (rate limit, timeout, connection error, provider 5xx, or an
  unrecognized error shape): the document is set `FAILED` with a generic
  message, then the error is rethrown so BullMQ retries the job
  (`DOCUMENT_PROCESSING_MAX_ATTEMPTS`, exponential backoff — same mechanism
  as Phase 6).
- **Not retryable** (bad API key, permission denied, model not found, bad
  request, dimension mismatch, empty chunk text): `FAILED` with a safe error
  code, no retry — retrying a misconfiguration wastes attempts.

## pgvector

`DocumentChunk.embedding` is `vector(1536)` (Postgres extension `vector`,
enabled via `CREATE EXTENSION IF NOT EXISTS vector` in
`prisma/migrations/20260827090000_add_pgvector_embeddings`). Local Postgres
now runs the `pgvector/pgvector:pg16` image instead of `postgres:16-alpine`
(same Postgres 16 underneath, just with the extension binaries added — no
custom image needed, no change to the existing data volume format).

**Prisma has no native vector scalar**, so the column is declared
`Unsupported("vector(1536)")`. This means it cannot be read or written
through normal Prisma Client calls (`create`, `update`, `select`, ...) — all
vector reads/writes go through raw SQL, isolated entirely in
`VectorRepository` (`src/vector/vector.repository.ts`). Nothing else in the
app issues raw SQL.

`embeddingModel` (plain `String?` column, ordinary Prisma field) records
which model produced each chunk's vector, so a future model change never
gets silently treated as compatible with old embeddings — see "Changing the
embedding model" below.

### Similarity metric & index

**Cosine distance**, consistently: pgvector's `<=>` operator, an HNSW index
built with `vector_cosine_ops`, and `similarity = 1 - distance` in the API
response. HNSW (not IVFFlat) because it builds incrementally with no
up-front training/clustering step — the right tradeoff for a small,
growing development dataset where correctness matters more than raw query
throughput.

**Important Prisma+pgvector caveat:** the HNSW index is created by raw SQL
in the migration and is *not* declared anywhere in `schema.prisma` (Prisma
has no schema syntax for it). Running `prisma migrate dev` again — which
diffs the live database against the schema — will see that index as drift
and generate a migration that **drops it**. Once schema changes are needed
in this file going forward, hand-write the migration SQL (as the existing
migrations already do) and apply it with `prisma migrate deploy`, or apply it
manually; avoid `prisma migrate dev` on a database that already has this
index unless you immediately verify (`\d "DocumentChunk"`) and restore the
index if it gets dropped.

## Vector search

```
VectorSearchService -> VectorRepository -> PostgreSQL/pgvector
```

`VectorSearchService.search({ organizationId, query, topK })`:
1. Validates `query` is non-empty and `topK` is within
   `[1, VECTOR_SEARCH_MAX_TOP_K]` (default `VECTOR_SEARCH_DEFAULT_TOP_K`).
2. Embeds `query` server-side via `EmbeddingService` — the backend always
   generates the query vector; a client can never supply a raw vector.
3. Calls `VectorRepository.search`, which runs one SQL query joining
   `DocumentChunk` to `Document`, filtered by
   `Document.organizationId = :organizationId AND Document.status = 'READY'
   AND embedding IS NOT NULL`, ordered by cosine distance, with an optional
   `VECTOR_SEARCH_MIN_SIMILARITY` threshold applied in the same `WHERE`
   clause (not filtered after the fact).

### Tenant isolation

The organization filter is part of the SQL query itself — never applied to
results afterward in application code. A request can only ever see chunks
whose `Document.organizationId` matches the caller's own organization
(enforced by the existing `OrganizationMembershipGuard` on top of this).
Verified by `test/vector-search.e2e-spec.ts`: organization A's search never
returns organization B's chunks and vice versa, even when both contain
near-identical text.

`FAILED` documents and documents with no embedding yet (still `UPLOADED`/
`PROCESSING`) are excluded by the same query — never by post-filtering.

### API

```
POST /organizations/:organizationId/documents/search
Body: { "query": "How do employees request vacation?", "topK": 5 }
```

Requires authentication, organization membership, and `document:read`
(reuses the Phase 5 permission — search is a read operation, no new
permission key was introduced). Response is an array of
`{ documentId, chunkId, chunkIndex, content, similarity }` — no storage
paths, no provider details, no AI-generated answer.

## Changing the embedding model

The vector column's dimension is fixed by Postgres at migration time. If
`EMBEDDING_MODEL`/`EMBEDDING_DIMENSIONS` ever changes to a different
dimension:

1. Existing embeddings are **not** compatible with the new model/dimension —
   `embeddingModel` on each `DocumentChunk` identifies which ones need
   re-embedding.
2. A new migration is required to change the column type (pgvector requires
   `ALTER COLUMN ... TYPE vector(N)`, which only succeeds if existing rows
   are cleared or cast compatibly) and rebuild the HNSW index.
3. Full re-embedding infrastructure (a job that walks existing chunks and
   regenerates vectors) is intentionally not built in this phase — only the
   `embeddingModel` metadata needed to identify affected rows later.

## Local development

```bash
docker compose up -d postgres redis   # postgres image now includes pgvector
pnpm --filter api prisma:migrate
pnpm --filter api dev                 # API
pnpm --filter api worker:dev          # worker, separate terminal
```

`OPENAI_API_KEY` must be a real key for actual embedding generation to
succeed; any non-empty string lets the API/worker boot (the OpenAI client
validates presence, not validity, at construction), which is sufficient for
routes/tests that don't call the embedding provider.
