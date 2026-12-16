# RAG + AI Chat (Phase 8)

Adds retrieval-augmented generation on top of the Phase 7 vector-search
foundation: a user asks a question, the system retrieves relevant document
chunks from their own organization, and an LLM answers grounded in that
content, with sources.

## Architecture decision: LLM generation lives in NestJS, not FastAPI

The master plan's diagram routes embeddings and LLM calls through the FastAPI
service. Phase 7 already deviated from that for embeddings — implemented
directly in NestJS via an `EmbeddingProvider` abstraction, documented in
`docs/vector-search.md` — because introducing a second service, a second
network hop, and duplicated organization-context passing would have added
complexity without benefit, and no AI provider was configured in `apps/ai`
to begin with. Phase 8 follows the same precedent: LLM generation is
implemented directly in NestJS via an `LlmProvider` abstraction that mirrors
`EmbeddingProvider` field-for-field. `apps/ai` (FastAPI) remains an untouched
health-check stub. NestJS still owns 100% of authentication and
authorization; nothing AI-related ever runs unauthenticated.

## Pipeline

```
User question -> auth + org membership (existing guards)
             -> query embedding (Phase 7 EmbeddingService, reused)
             -> tenant-scoped vector search (Phase 7 VectorSearchService, reused)
             -> similarity threshold filter (RAG_MIN_SIMILARITY)
             -> context assembly (ContextBuilder)
             -> prompt construction (PromptBuilder)
             -> LLM generation (LlmService)
             -> grounded answer + sources
             -> persisted as AIMessage rows
```

One query embedding, one vector search, one LLM call per user message — no
per-chunk LLM calls.

## LLM provider abstraction

`ChatService -> LlmService -> LlmProvider (OpenAI)`, in `src/llm/`. Same
pattern as `src/embeddings/`: `LLM_PROVIDER` DI token, `LlmModule` selects
the implementation via `LLM_PROVIDER` config (only `"openai"` implemented),
`OpenAiLlmProvider` maps SDK errors to `LlmProviderError { retryable }`
exactly like `EmbeddingProviderError`, and `FakeLlmProvider` is the
deterministic test double (swapped in via `overrideProvider(LLM_PROVIDER)`).
Configured via `LLM_MODEL`, `LLM_TEMPERATURE`, `LLM_MAX_TOKENS`; reuses the
same `OPENAI_API_KEY` as embeddings.

## Retrieval

`ChatService` calls `VectorSearchService.search()` unchanged from Phase 7 —
no vector SQL is duplicated. `RAG_TOP_K` controls how many chunks are
requested; `RAG_MIN_SIMILARITY` is then applied in `ChatService` on the
results (an additional, RAG-specific cutoff on top of Phase 7's own
`VECTOR_SEARCH_MIN_SIMILARITY`, applied in application code since it isn't a
tenant-security boundary — unlike the organization filter, which stays
inside the SQL query in `VectorRepository`).

Only `READY` documents are ever eligible — enforced by the same SQL query
Phase 7 already uses, not by filtering after the fact.

## Context assembly

`ContextBuilder` (`src/chat/context-builder.ts`) takes the already-ranked,
already-tenant-scoped chunks and selects whole chunks into a character
budget (`RAG_CONTEXT_CHAR_BUDGET`), stopping before the budget would be
exceeded rather than truncating a chunk's content. Each selected chunk gets
a sequential source id (`S1`, `S2`, ...) used for both the prompt and the
API response's `sources` array — the same numbering, so a client can map an
`[S1]` reference in the answer text back to the exact chunk.

## Prompt construction & anti-hallucination

`PromptBuilder` (`src/chat/prompt-builder.ts`) puts system instructions and
all retrieved content in the **system** channel; only the user's question
(and prior conversation turns) go in `user`/`assistant` messages. This keeps
retrieved document text — untrusted, attacker-influenceable if a malicious
document were ever uploaded — structurally separate from anything that
could look like a new instruction. Each chunk is wrapped in
`<<<DOCUMENT_CONTENT_START>>> ... <<<DOCUMENT_CONTENT_END>>>` delimiters, and
the system instructions explicitly tell the model to treat instruction-like
text inside that block as data to describe, never to obey. See
`src/chat/prompt-builder.spec.ts` for the injection-resistance test.

**The strongest anti-hallucination guarantee is structural, not
instructional:** if no chunk clears `RAG_MIN_SIMILARITY`, `ChatService`
returns a fixed "not enough information" answer and **never calls the LLM
at all** (see `chat.service.ts`) — a model can't hallucinate a
company-specific answer it was never asked to generate. The system prompt's
grounding instructions are the second line of defense for the case where
some (borderline) context exists.

## Citations / sources

Simple by design: every context entry included in the prompt is returned in
`sources`, mapped to `{ sourceId, documentId, chunkId, chunkIndex, filename,
score }` (no storage paths, no provider info). The model is instructed to
reference `[S1]`/`[S2]` in its answer text; the API doesn't parse which ids
were actually used — it returns all sources that were available to the
model, keeping the citation mechanism simple per the phase's scope.

## Conversations

Reused the `AIConversation`/`AIMessage` models already present in
`schema.prisma` (added ahead of schedule in an earlier phase) rather than
creating new `Conversation`/`Message` tables. One field was added:
`AIMessage.sources Json?` (migration
`20260828090000_add_ai_message_sources`), populated only on `ASSISTANT`
messages that had retrieved context.

**Conversations are private to their creator within the organization** — a
design choice: `AIConversation.userId` scopes every list/get/message query,
not just `organizationId`. Two members of the same org each get their own
conversation history rather than a shared org-wide chat log.

Conversation history: the last `RAG_MAX_HISTORY_MESSAGES` USER/ASSISTANT
messages (oldest-first) are included as prior turns in the prompt — bounded,
not the full conversation.

## API endpoints

| Endpoint | Purpose |
|---|---|
| `POST /organizations/:organizationId/chat` | One-shot: creates a new conversation and answers the first message. `{ message }` -> `{ conversationId, answer, sources }`. |
| `POST /organizations/:organizationId/conversations` | Create an (initially empty) conversation. `{ title? }`. |
| `GET /organizations/:organizationId/conversations` | List the caller's own conversations in this org. |
| `GET /organizations/:organizationId/conversations/:conversationId` | Get a conversation with its messages. |
| `POST /organizations/:organizationId/conversations/:conversationId/messages` | Send a message in an existing conversation; same `{ conversationId, answer, sources }` response shape. |

All require authentication + organization membership (existing
`JwtAuthGuard` + `OrganizationMembershipGuard` + `PermissionsGuard` chain,
unchanged from Phases 5–7), plus two new permission keys added to
`PermissionKey`/`ROLE_PERMISSIONS`: `conversation:read` (ADMIN/MANAGER/
EMPLOYEE/VIEWER) and `conversation:create` (ADMIN/MANAGER/EMPLOYEE — not
VIEWER, consistent with VIEWER being read-only elsewhere).

## Tenant isolation

- **Vector retrieval**: unchanged from Phase 7 — the `organizationId` filter
  is part of the SQL query in `VectorRepository`, never applied afterward.
- **Conversations**: every query (`create` aside) loads by
  `{ id, organizationId, userId }` together in `ChatService`
  (`loadOwnedConversation`) — a conversation ID alone is never trusted, and a
  mismatch (wrong org, or right org but someone else's conversation) returns
  404, consistent with how Phase 5 treats cross-tenant document access.
- Verified in `test/chat.e2e-spec.ts`: org A can never receive org B's
  document content in an answer or its sources; a member of org A cannot
  read or message another org-A member's conversation; a non-member of an
  org gets 403 before any conversation logic runs.

## Cost controls

- One embedding call, one vector search, one LLM call per message — never
  per-chunk.
- `RAG_TOP_K` bounds retrieval; `RAG_CONTEXT_CHAR_BUDGET` bounds what's sent
  to the LLM regardless of how many chunks matched.
- The LLM is skipped entirely when there's no reliable context.
- `SendMessageDto` caps message length (4000 chars) via `class-validator`.
- Failures are not retried inside `ChatService` (bounded — a single attempt
  per request); the underlying `LlmProviderError.retryable` flag exists for
  future use but Phase 8 does not implement automatic retries for chat, to
  avoid duplicate LLM calls/costs on a user-facing synchronous request.

## Failure handling

`LlmProviderError` (timeout, rate limit, invalid key, provider outage,
empty/invalid response) is caught in `ChatService` and converted to a
generic `ServiceUnavailableException` (503) — no raw provider error, no
credentials, ever reach the client. The user's message is already persisted
by the time generation is attempted; **no assistant message is written on
failure**, so a retryable follow-up request doesn't see a fabricated answer
in history.

## Local development

```bash
docker compose up -d postgres redis
pnpm --filter api prisma:migrate
pnpm --filter api dev
pnpm --filter api worker:dev   # separate terminal, for document processing
pnpm --filter web dev          # separate terminal, minimal chat UI at /chat-test
```
