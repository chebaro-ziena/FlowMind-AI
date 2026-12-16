-- Phase 10: Workflow Automation Engine.
-- Workflow/WorkflowNode/WorkflowRun/WorkflowExecution were created in the
-- init migration but never used by any application code (grep-verified),
-- so this migration replaces their shape outright rather than layering
-- deprecated columns on top of them.

-- CreateEnum
CREATE TYPE "WorkflowStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED');
CREATE TYPE "StepRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED');

-- DropForeignKey
ALTER TABLE "WorkflowExecution" DROP CONSTRAINT "WorkflowExecution_workflowRunId_fkey";
ALTER TABLE "WorkflowRun" DROP CONSTRAINT "WorkflowRun_workflowId_fkey";
ALTER TABLE "WorkflowNode" DROP CONSTRAINT "WorkflowNode_workflowId_fkey";

-- DropTable
DROP TABLE "WorkflowExecution";
DROP TABLE "WorkflowRun";
DROP TABLE "WorkflowNode";

-- AlterTable: Workflow
ALTER TABLE "Workflow" ADD COLUMN "createdById" TEXT;
ALTER TABLE "Workflow" ADD COLUMN "description" TEXT;
ALTER TABLE "Workflow" ADD COLUMN "status" "WorkflowStatus" NOT NULL DEFAULT 'DRAFT';
-- Backfill createdById for any pre-existing rows (none expected — table was unused) before enforcing NOT NULL.
UPDATE "Workflow" w SET "createdById" = (
  SELECT m."userId" FROM "Membership" m WHERE m."organizationId" = w."organizationId" LIMIT 1
) WHERE "createdById" IS NULL;
DELETE FROM "Workflow" WHERE "createdById" IS NULL;
ALTER TABLE "Workflow" ALTER COLUMN "createdById" SET NOT NULL;
ALTER TABLE "Workflow" ADD CONSTRAINT "Workflow_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable: WorkflowDefinition
CREATE TABLE "WorkflowDefinition" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "steps" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowDefinition_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WorkflowDefinition_workflowId_version_key" ON "WorkflowDefinition"("workflowId", "version");
ALTER TABLE "WorkflowDefinition" ADD CONSTRAINT "WorkflowDefinition_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: WorkflowExecution (recreated with the new shape)
CREATE TABLE "WorkflowExecution" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "workflowDefinitionId" TEXT NOT NULL,
    "status" "WorkflowRunStatus" NOT NULL DEFAULT 'PENDING',
    "triggeredById" TEXT NOT NULL,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowExecution_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "WorkflowExecution_organizationId_idx" ON "WorkflowExecution"("organizationId");
CREATE INDEX "WorkflowExecution_workflowId_idx" ON "WorkflowExecution"("workflowId");
CREATE INDEX "WorkflowExecution_status_idx" ON "WorkflowExecution"("status");
ALTER TABLE "WorkflowExecution" ADD CONSTRAINT "WorkflowExecution_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkflowExecution" ADD CONSTRAINT "WorkflowExecution_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkflowExecution" ADD CONSTRAINT "WorkflowExecution_workflowDefinitionId_fkey" FOREIGN KEY ("workflowDefinitionId") REFERENCES "WorkflowDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "WorkflowExecution" ADD CONSTRAINT "WorkflowExecution_triggeredById_fkey" FOREIGN KEY ("triggeredById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable: WorkflowStepRun
CREATE TABLE "WorkflowStepRun" (
    "id" TEXT NOT NULL,
    "workflowExecutionId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "status" "StepRunStatus" NOT NULL DEFAULT 'PENDING',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "input" JSONB,
    "output" JSONB,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowStepRun_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WorkflowStepRun_workflowExecutionId_stepId_key" ON "WorkflowStepRun"("workflowExecutionId", "stepId");
ALTER TABLE "WorkflowStepRun" ADD CONSTRAINT "WorkflowStepRun_workflowExecutionId_fkey" FOREIGN KEY ("workflowExecutionId") REFERENCES "WorkflowExecution"("id") ON DELETE CASCADE ON UPDATE CASCADE;
