-- Enable pgvector
CREATE EXTENSION IF NOT EXISTS vector;

-- AlterTable: add the embedding column (dimension fixed to match
-- EMBEDDING_DIMENSIONS=1536 / text-embedding-3-small) and a model tag so
-- embeddings from a future, differently-dimensioned model are never mixed in.
ALTER TABLE "DocumentChunk"
ADD COLUMN "embedding" vector(1536),
ADD COLUMN "embeddingModel" TEXT;

-- Cosine-distance HNSW index: builds incrementally (no training step needed,
-- unlike IVFFlat), which suits a small/growing development dataset better.
-- Rows with a NULL embedding (not yet processed) are simply excluded.
CREATE INDEX "DocumentChunk_embedding_hnsw_idx"
ON "DocumentChunk"
USING hnsw ("embedding" vector_cosine_ops);
