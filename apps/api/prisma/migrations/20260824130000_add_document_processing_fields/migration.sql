-- AlterTable
ALTER TABLE "Document"
ADD COLUMN     "processingStartedAt" TIMESTAMP(3),
ADD COLUMN     "processedAt" TIMESTAMP(3),
ADD COLUMN     "processingError" TEXT,
ADD COLUMN     "processingAttempts" INTEGER NOT NULL DEFAULT 0;
